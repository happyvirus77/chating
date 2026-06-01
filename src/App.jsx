import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hash, Image, LogOut, Menu, MessageCircle, Plus, Search, Send, UserRound } from 'lucide-react';
import { isSupabaseConfigured, supabase } from './supabaseClient';

const defaultMessages = {};
const imageBucketName = 'chat-images';

function getCurrentTimeLabel() {
  return new Intl.DateTimeFormat('ko-KR', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date());
}

function getTimeLabelFromValue(value) {
  if (!value) return getCurrentTimeLabel();

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return getCurrentTimeLabel();

  return new Intl.DateTimeFormat('ko-KR', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function getUsernameFromEmail(email) {
  return email.split('@')[0] || 'user';
}

function sleep(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function isJwtIssuedAtFutureError(error) {
  return error?.message?.toLowerCase().includes('jwt issued at future');
}

async function withJwtClockRetry(request, retries = 3) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const result = await request();

    if (!isJwtIssuedAtFutureError(result.error)) return result;

    lastError = result.error;
    await sleep(1000 * (attempt + 1));
  }

  return { data: null, error: lastError };
}

function getChannelDescription(channelName) {
  return `${channelName} 채널에서 대화를 시작해보세요.`;
}

function getMessageText(messageRow) {
  return messageRow.content ?? messageRow.text ?? messageRow.message ?? '';
}

function getMessageSender(messageRow, currentUser) {
  if (messageRow.user_id && messageRow.user_id === currentUser?.id) {
    return currentUser.email ?? '나';
  }

  return (
    messageRow.user_email ??
    messageRow.email ??
    messageRow.sender ??
    (messageRow.user_id ? `사용자 ${messageRow.user_id.slice(0, 8)}` : '익명')
  );
}

function getPresenceUsers(presenceState) {
  const usersById = new Map();

  Object.values(presenceState).forEach((presences) => {
    presences.forEach((presence) => {
      if (!presence.user_id) return;

      usersById.set(presence.user_id, {
        id: presence.user_id,
        email: presence.email ?? '',
        username: presence.username ?? '',
        onlineAt: presence.online_at ?? '',
      });
    });
  });

  return [...usersById.values()].sort((firstUser, secondUser) =>
    (firstUser.username || firstUser.email).localeCompare(secondUser.username || secondUser.email),
  );
}

function getPresenceDisplayName(user) {
  return user.username || user.email || `사용자 ${user.id.slice(0, 8)}`;
}

function getProfileDisplayName(profile) {
  return profile.username || profile.email || `사용자 ${profile.id.slice(0, 8)}`;
}

function createDisplayMessage(messageRow, currentUser) {
  const text = getMessageText(messageRow);
  const imageUrl = messageRow.image_url ?? '';

  return {
    id: String(messageRow.id ?? `${messageRow.channel_id}-${messageRow.created_at}-${text}-${imageUrl}`),
    sender: getMessageSender(messageRow, currentUser),
    time: getTimeLabelFromValue(messageRow.created_at),
    text,
    imageUrl,
    isMine: Boolean(messageRow.user_id && messageRow.user_id === currentUser?.id),
  };
}

function createDirectDisplayMessage(messageRow, currentUser, selectedUser) {
  const text = getMessageText(messageRow);
  const imageUrl = messageRow.image_url ?? '';
  const isMine = messageRow.sender_id === currentUser?.id;
  const sender = isMine
    ? currentUser?.email || '나'
    : selectedUser
      ? getProfileDisplayName(selectedUser)
      : messageRow.sender_email || `사용자 ${messageRow.sender_id?.slice(0, 8) ?? ''}`;

  return {
    id: String(messageRow.id ?? `${messageRow.sender_id}-${messageRow.receiver_id}-${messageRow.created_at}-${text}`),
    sender,
    time: getTimeLabelFromValue(messageRow.created_at),
    text,
    imageUrl,
    isMine,
  };
}

function isSameMessage(currentMessage, nextMessage) {
  if (currentMessage.id === nextMessage.id) return true;

  return Boolean(
    nextMessage.imageUrl &&
      currentMessage.imageUrl === nextMessage.imageUrl &&
      currentMessage.text === nextMessage.text,
  );
}

function getStorageFilePath({ channelId, userId, file, dmUserId = '' }) {
  const extension = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  const baseName = file.name.replace(/\.[^/.]+$/, '') || 'image';
  const safeFileName = baseName.replace(/[^a-zA-Z0-9._-]/g, '-');
  const uniqueId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  if (dmUserId) return `dm/${userId}/${dmUserId}/${uniqueId}-${safeFileName}.${extension}`;

  return `channels/${channelId}/${userId}/${uniqueId}-${safeFileName}.${extension}`;
}

async function ensureUserProfile(user) {
  if (!supabase || !user?.id || !user?.email) return;

  const { data: existingProfile, error: selectError } = await withJwtClockRetry(() =>
    supabase.from('profiles').select('id').eq('id', user.id).maybeSingle(),
  );

  if (selectError) throw selectError;
  if (existingProfile) return;

  const { error: insertError } = await withJwtClockRetry(() =>
    supabase.from('profiles').insert({
      id: user.id,
      email: user.email,
      username: getUsernameFromEmail(user.email),
      avatar_url: null,
    }),
  );

  if (insertError) throw insertError;
}

function App() {
  const [session, setSession] = useState(null);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [channels, setChannels] = useState([]);
  const [selectedChannelId, setSelectedChannelId] = useState('');
  const [isChannelsLoading, setIsChannelsLoading] = useState(true);
  const [channelsError, setChannelsError] = useState('');
  const [isChannelCreating, setIsChannelCreating] = useState(false);
  const [profiles, setProfiles] = useState([]);
  const [isProfilesLoading, setIsProfilesLoading] = useState(false);
  const [profilesError, setProfilesError] = useState('');
  const [selectedDmUser, setSelectedDmUser] = useState(null);
  const [activeChatMode, setActiveChatMode] = useState('channel');
  const [messagesByChannel, setMessagesByChannel] = useState(defaultMessages);
  const [directMessagesByUser, setDirectMessagesByUser] = useState(defaultMessages);
  const [messageText, setMessageText] = useState('');
  const [selectedImageFile, setSelectedImageFile] = useState(null);
  const [messageError, setMessageError] = useState('');
  const [isMessageSending, setIsMessageSending] = useState(false);
  const [brokenImageIds, setBrokenImageIds] = useState(() => new Set());
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [newChannelName, setNewChannelName] = useState('');
  const [channelError, setChannelError] = useState('');
  const imageInputRef = useRef(null);

  useEffect(() => {
    if (!supabase) return undefined;

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session?.user) return;

    ensureUserProfile(session.user).catch((error) => {
      setAuthMessage(`프로필 저장 실패: ${error.message}`);
    });
  }, [session]);

  useEffect(() => {
    if (session?.user) return;

    setProfiles([]);
    setSelectedDmUser(null);
    setActiveChatMode('channel');
  }, [session]);

  const fetchChannels = useCallback(async (preferredChannelId = '') => {
    setIsChannelsLoading(true);
    setChannelsError('');

    if (!supabase) {
      setChannels([]);
      setSelectedChannelId('');
      setChannelsError('Supabase 환경변수를 설정하면 채널 목록을 불러올 수 있습니다.');
      setIsChannelsLoading(false);
      return [];
    }

    const { data, error } = await supabase
      .from('channels')
      .select('id, name, description, created_at, user_id')
      .order('created_at', { ascending: false });

    if (error) {
      setChannels([]);
      setSelectedChannelId('');
      setChannelsError(`채널 목록을 불러오지 못했습니다: ${error.message}`);
      setIsChannelsLoading(false);
      return [];
    }

    const nextChannels = data ?? [];

    setChannels(nextChannels);
    setSelectedChannelId((currentId) => {
      if (preferredChannelId && nextChannels.some((channel) => channel.id === preferredChannelId)) {
        return preferredChannelId;
      }

      if (nextChannels.some((channel) => channel.id === currentId)) return currentId;
      return nextChannels[0]?.id ?? '';
    });
    setIsChannelsLoading(false);

    return nextChannels;
  }, []);

  useEffect(() => {
    fetchChannels();
  }, [fetchChannels]);

  const fetchProfiles = useCallback(async () => {
    setProfilesError('');

    if (!supabase || !session?.user?.id) {
      setProfiles([]);
      return [];
    }

    setIsProfilesLoading(true);

    const { data, error } = await supabase
      .from('profiles')
      .select('id, email, username, avatar_url')
      .neq('id', session.user.id);

    setIsProfilesLoading(false);

    if (error) {
      setProfiles([]);
      setProfilesError(`사용자 목록을 불러오지 못했습니다: ${error.message}`);
      return [];
    }

    const nextProfiles = (data ?? []).sort((firstProfile, secondProfile) =>
      getProfileDisplayName(firstProfile).localeCompare(getProfileDisplayName(secondProfile)),
    );

    setProfiles(nextProfiles);

    return nextProfiles;
  }, [session?.user?.id]);

  useEffect(() => {
    fetchProfiles();
  }, [fetchProfiles]);

  const selectedChannel = useMemo(
    () => channels.find((channel) => channel.id === selectedChannelId) ?? null,
    [channels, selectedChannelId],
  );

  const isDmMode = activeChatMode === 'dm';
  const currentMessages =
    isDmMode && selectedDmUser
      ? directMessagesByUser[selectedDmUser.id] ?? []
      : selectedChannelId
        ? messagesByChannel[selectedChannelId] ?? []
        : [];
  const userEmail = session?.user?.email;

  const appendRealtimeMessage = useCallback((messageRow) => {
    if (!messageRow?.channel_id) return;

    const nextMessage = createDisplayMessage(messageRow, session?.user);

    setMessagesByChannel((currentMessagesByChannel) => {
      const channelMessages = currentMessagesByChannel[messageRow.channel_id] ?? [];

      if (channelMessages.some((message) => isSameMessage(message, nextMessage))) {
        return currentMessagesByChannel;
      }

      return {
        ...currentMessagesByChannel,
        [messageRow.channel_id]: [...channelMessages, nextMessage],
      };
    });
  }, [session?.user]);

  const appendDirectMessage = useCallback((messageRow) => {
    if (!session?.user?.id || !selectedDmUser?.id) return;

    const isRelatedToCurrentUser =
      messageRow.sender_id === session.user.id || messageRow.receiver_id === session.user.id;
    const isSelectedConversation =
      (messageRow.sender_id === session.user.id && messageRow.receiver_id === selectedDmUser.id) ||
      (messageRow.sender_id === selectedDmUser.id && messageRow.receiver_id === session.user.id);

    if (!isRelatedToCurrentUser || !isSelectedConversation) return;

    const nextMessage = createDirectDisplayMessage(messageRow, session.user, selectedDmUser);

    setDirectMessagesByUser((currentMessagesByUser) => {
      const dmMessages = currentMessagesByUser[selectedDmUser.id] ?? [];

      if (dmMessages.some((message) => isSameMessage(message, nextMessage))) {
        return currentMessagesByUser;
      }

      return {
        ...currentMessagesByUser,
        [selectedDmUser.id]: [...dmMessages, nextMessage],
      };
    });
  }, [selectedDmUser, session?.user]);

  useEffect(() => {
    if (!supabase || !selectedChannelId) return undefined;

    const subscription = supabase
      .channel(`messages:${selectedChannelId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `channel_id=eq.${selectedChannelId}`,
        },
        (payload) => {
          if (payload.new?.channel_id !== selectedChannelId) return;
          appendRealtimeMessage(payload.new);
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(subscription);
    };
  }, [appendRealtimeMessage, selectedChannelId]);

  useEffect(() => {
    if (!supabase || !session?.user?.id || !selectedDmUser?.id) return undefined;

    const receiverSubscription = supabase
      .channel(`direct-messages:received:${session.user.id}:${selectedDmUser.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'direct_messages',
          filter: `receiver_id=eq.${session.user.id}`,
        },
        (payload) => {
          appendDirectMessage(payload.new);
        },
      )
      .subscribe();

    const senderSubscription = supabase
      .channel(`direct-messages:sent:${session.user.id}:${selectedDmUser.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'direct_messages',
          filter: `sender_id=eq.${session.user.id}`,
        },
        (payload) => {
          appendDirectMessage(payload.new);
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(receiverSubscription);
      supabase.removeChannel(senderSubscription);
    };
  }, [appendDirectMessage, selectedDmUser?.id, session?.user?.id]);

  useEffect(() => {
    if (!supabase || !selectedChannelId || !session?.user) {
      setOnlineUsers([]);
      return undefined;
    }

    const presenceChannel = supabase.channel(`presence:${selectedChannelId}`, {
      config: {
        presence: {
          key: session.user.id,
        },
      },
    });

    const syncOnlineUsers = () => {
      setOnlineUsers(getPresenceUsers(presenceChannel.presenceState()));
    };

    presenceChannel
      .on('presence', { event: 'sync' }, syncOnlineUsers)
      .on('presence', { event: 'join' }, syncOnlineUsers)
      .on('presence', { event: 'leave' }, syncOnlineUsers)
      .subscribe(async (status) => {
        if (status !== 'SUBSCRIBED') return;

        await presenceChannel.track({
          user_id: session.user.id,
          email: session.user.email ?? '',
          username: session.user.user_metadata?.username ?? getUsernameFromEmail(session.user.email ?? ''),
          channel_id: selectedChannelId,
          online_at: new Date().toISOString(),
        });
      });

    return () => {
      setOnlineUsers([]);
      presenceChannel.untrack();
      supabase.removeChannel(presenceChannel);
    };
  }, [selectedChannelId, session?.user]);

  const handleAuthSubmit = async (mode) => {
    const email = authEmail.trim();

    if (!supabase) {
      setAuthMessage('Supabase 환경변수를 먼저 설정해주세요.');
      return;
    }

    if (!email || !authPassword) {
      setAuthMessage('이메일과 비밀번호를 모두 입력해주세요.');
      return;
    }

    setIsAuthLoading(true);
    setAuthMessage('');

    const authRequest =
      mode === 'signUp'
        ? supabase.auth.signUp({ email, password: authPassword })
        : supabase.auth.signInWithPassword({ email, password: authPassword });

    const { data, error } = await authRequest;

    if (error) {
      setAuthMessage(error.message);
    } else {
      let profileErrorMessage = '';
      if (data.user) {
        await ensureUserProfile(data.user).catch((profileError) => {
          profileErrorMessage = profileError.message;
        });
      }

      setAuthMessage(
        profileErrorMessage
          ? `프로필 저장 실패: ${profileErrorMessage}`
          : mode === 'signUp'
            ? '회원가입이 완료되었습니다.'
            : '로그인되었습니다.',
      );
      setAuthPassword('');
    }

    setIsAuthLoading(false);
  };

  const handleSignOut = async () => {
    if (!supabase) return;

    setIsAuthLoading(true);
    await supabase.auth.signOut();
    setAuthPassword('');
    setAuthMessage('로그아웃되었습니다.');
    setIsAuthLoading(false);
  };

  const handleCreateChannel = async (event) => {
    event.preventDefault();

    const trimmedName = newChannelName.trim();

    if (!trimmedName) {
      setChannelError('채널명을 입력해주세요.');
      return;
    }

    if (!supabase) {
      setChannelError('Supabase 설정 후 채널을 생성할 수 있습니다.');
      return;
    }

    if (!session?.user?.id) {
      setChannelError('로그인 후 채널을 생성할 수 있습니다.');
      return;
    }

    setChannelError('');
    setIsChannelCreating(true);

    const normalizedName = trimmedName.toLocaleLowerCase();
    const isDuplicateInList = channels.some(
      (channel) => channel.name.trim().toLocaleLowerCase() === normalizedName,
    );

    if (isDuplicateInList) {
      setChannelError('이미 존재하는 채널명입니다.');
      setIsChannelCreating(false);
      return;
    }

    const { data: existingChannel, error: duplicateError } = await supabase
      .from('channels')
      .select('id')
      .ilike('name', trimmedName)
      .maybeSingle();

    if (duplicateError) {
      setChannelError(`채널명 확인 실패: ${duplicateError.message}`);
      setIsChannelCreating(false);
      return;
    }

    if (existingChannel) {
      setChannelError('이미 존재하는 채널명입니다.');
      setIsChannelCreating(false);
      return;
    }

    const { data, error } = await supabase
      .from('channels')
      .insert({
        name: trimmedName,
        description: getChannelDescription(trimmedName),
        user_id: session.user.id,
      })
      .select('id')
      .single();

    if (error) {
      const message =
        error.code === '23505' ? '이미 존재하는 채널명입니다.' : `채널 생성 실패: ${error.message}`;

      setChannelError(message);
      setIsChannelCreating(false);
      return;
    }

    await fetchChannels(data.id);
    setMessagesByChannel((currentMessagesByChannel) => ({
      ...currentMessagesByChannel,
      [data.id]: currentMessagesByChannel[data.id] ?? [],
    }));
    setNewChannelName('');
    setIsChannelCreating(false);
  };

  const handleImageChange = (event) => {
    const [file] = event.target.files ?? [];

    if (!file) {
      setSelectedImageFile(null);
      return;
    }

    if (!file.type.startsWith('image/')) {
      setSelectedImageFile(null);
      setMessageError('이미지 파일만 업로드할 수 있습니다.');
      event.target.value = '';
      return;
    }

    setSelectedImageFile(file);
    setMessageError('');
  };

  const handleSelectDmUser = (profile) => {
    setSelectedDmUser(profile);
    setActiveChatMode('dm');
    setMessageError('');
    setSelectedImageFile(null);

    if (imageInputRef.current) {
      imageInputRef.current.value = '';
    }
  };

  const handleSelectChannel = (channelId) => {
    setSelectedChannelId(channelId);
    setActiveChatMode('channel');
    setMessageError('');
  };

  const handleMessageImageError = (messageId) => {
    setBrokenImageIds((currentIds) => {
      const nextIds = new Set(currentIds);
      nextIds.add(messageId);
      return nextIds;
    });
  };

  const handleSendMessage = async (event) => {
    event.preventDefault();

    const trimmedMessage = messageText.trim();

    if (!supabase) {
      setMessageError('Supabase 설정 후 메시지를 보낼 수 있습니다.');
      return;
    }

    if (!session?.user?.id) {
      setMessageError('로그인 후 메시지를 보낼 수 있습니다.');
      return;
    }

    if (isDmMode && !selectedDmUser?.id) {
      setMessageError('DM 상대를 먼저 선택해주세요.');
      return;
    }

    if (!isDmMode && !selectedChannelId) return;
    if (!trimmedMessage && !selectedImageFile) return;

    setMessageError('');
    setIsMessageSending(true);

    let imageUrl = '';

    if (selectedImageFile) {
      const filePath = getStorageFilePath({
        channelId: selectedChannelId,
        dmUserId: isDmMode ? selectedDmUser.id : '',
        userId: session.user.id,
        file: selectedImageFile,
      });

      const { error: uploadError } = await supabase.storage
        .from(imageBucketName)
        .upload(filePath, selectedImageFile, {
          cacheControl: '3600',
          contentType: selectedImageFile.type,
          upsert: false,
        });

      if (uploadError) {
        setMessageError(`이미지 업로드 실패: ${uploadError.message}`);
        setIsMessageSending(false);
        return;
      }

      const { data: publicUrlData } = supabase.storage.from(imageBucketName).getPublicUrl(filePath);
      imageUrl = publicUrlData.publicUrl;
    }

    if (isDmMode) {
      const dmPayload = {
        sender_id: session.user.id,
        receiver_id: selectedDmUser.id,
        content: trimmedMessage,
        image_url: imageUrl || null,
      };

      const { data: insertedDirectMessage, error: directMessageError } = await supabase
        .from('direct_messages')
        .insert(dmPayload)
        .select('id, sender_id, receiver_id, content, image_url, created_at')
        .single();

      setIsMessageSending(false);

      if (directMessageError) {
        setMessageError(`DM 전송 실패: ${directMessageError.message}`);
        return;
      }

      appendDirectMessage(insertedDirectMessage ?? { ...dmPayload, created_at: new Date().toISOString() });
      setMessageText('');
      setSelectedImageFile(null);

      if (imageInputRef.current) {
        imageInputRef.current.value = '';
      }

      return;
    }

    const messagePayload = {
      channel_id: selectedChannelId,
      user_id: session.user.id,
      content: trimmedMessage,
      image_url: imageUrl || null,
    };

    const { data: insertedMessage, error } = await supabase
      .from('messages')
      .insert(messagePayload)
      .select('id, channel_id, user_id, content, image_url, created_at')
      .single();

    setIsMessageSending(false);

    if (error) {
      setMessageError(`메시지 전송 실패: ${error.message}`);
      return;
    }

    appendRealtimeMessage(insertedMessage ?? { ...messagePayload, created_at: new Date().toISOString() });
    setMessageText('');
    setSelectedImageFile(null);

    if (imageInputRef.current) {
      imageInputRef.current.value = '';
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-area">
          <button className="icon-button mobile-menu" type="button" aria-label="메뉴 열기">
            <Menu size={20} />
          </button>
          <div className="brand-mark">
            <Hash size={22} />
          </div>
          <div>
            <h1>Realtime Chat</h1>
            <span>Community Room</span>
          </div>
        </div>

        <div className="header-search" role="search">
          <Search size={18} />
          <input type="search" placeholder="메시지 또는 채널 검색" />
        </div>

        <div className="session-summary">
          {userEmail ? <span>{userEmail}</span> : <span>로그인이 필요합니다</span>}
        </div>
      </header>

      <main className="workspace chat-workspace">
        <aside className="sidebar channel-sidebar" aria-label="채널 목록">
          <div className="section-heading">
            <span>Channels</span>
          </div>

          <form className="channel-create" onSubmit={handleCreateChannel}>
            <label htmlFor="channel-name">새 채널 만들기</label>
            <div className="channel-create-row">
              <input
                id="channel-name"
                value={newChannelName}
                onChange={(event) => {
                  setNewChannelName(event.target.value);
                  if (channelError) setChannelError('');
                }}
                placeholder="채널명 입력"
                disabled={isChannelCreating}
              />
              <button
                className="create-channel-button"
                type="submit"
                aria-label="채널 생성"
                disabled={isChannelCreating}
              >
                <Plus size={18} />
              </button>
            </div>
            {channelError && <p className="form-error">{channelError}</p>}
          </form>

          {isChannelsLoading && <p className="channel-state">채널을 불러오는 중입니다...</p>}
          {channelsError && <p className="channel-state is-error">{channelsError}</p>}
          {!isChannelsLoading && !channelsError && channels.length === 0 && (
            <p className="channel-state">아직 생성된 채널이 없습니다.</p>
          )}

          <nav className="channel-list">
            {channels.map((channel) => {
              const isActive = !isDmMode && channel.id === selectedChannelId;

              return (
                <button
                  className={`channel-item ${isActive ? 'is-active' : ''}`}
                  type="button"
                  key={channel.id}
                  onClick={() => handleSelectChannel(channel.id)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <Hash size={17} />
                  <span>{channel.name}</span>
                </button>
              );
            })}
          </nav>

          <div className="sidebar-section dm-section">
            <div className="section-heading">
              <span>Direct Messages</span>
            </div>

            {!userEmail && <p className="channel-state">로그인 후 사용자 목록을 볼 수 있습니다.</p>}
            {userEmail && isProfilesLoading && <p className="channel-state">사용자를 불러오는 중입니다...</p>}
            {userEmail && profilesError && <p className="channel-state is-error">{profilesError}</p>}
            {userEmail && !isProfilesLoading && !profilesError && profiles.length === 0 && (
              <p className="channel-state">대화할 사용자가 없습니다.</p>
            )}

            <nav className="dm-user-list" aria-label="DM 사용자 목록">
              {profiles.map((profile) => {
                const isActive = isDmMode && selectedDmUser?.id === profile.id;

                return (
                  <button
                    className={`dm-user-button ${isActive ? 'is-active' : ''}`}
                    type="button"
                    key={profile.id}
                    onClick={() => handleSelectDmUser(profile)}
                    aria-current={isActive ? 'page' : undefined}
                  >
                    <div className="dm-avatar" aria-hidden="true">
                      {getProfileDisplayName(profile).slice(0, 1).toUpperCase()}
                    </div>
                    <span>{getProfileDisplayName(profile)}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </aside>

        <section className={`chat-panel basic-chat-panel ${isDmMode ? 'dm-chat-panel' : ''}`} aria-label="실시간 채팅">
          <div className="auth-panel" aria-label="인증 영역">
            {userEmail ? (
              <div className="auth-status">
                <div>
                  <span>로그인한 사용자</span>
                  <strong>{userEmail}</strong>
                </div>
                <button
                  className="logout-button"
                  type="button"
                  onClick={handleSignOut}
                  disabled={isAuthLoading}
                >
                  <LogOut size={18} />
                  로그아웃
                </button>
              </div>
            ) : (
              <form className="auth-form" onSubmit={(event) => event.preventDefault()}>
                <div className="auth-field">
                  <label htmlFor="auth-email">이메일</label>
                  <input
                    id="auth-email"
                    type="email"
                    value={authEmail}
                    onChange={(event) => setAuthEmail(event.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                  />
                </div>
                <div className="auth-field">
                  <label htmlFor="auth-password">비밀번호</label>
                  <input
                    id="auth-password"
                    type="password"
                    value={authPassword}
                    onChange={(event) => setAuthPassword(event.target.value)}
                    placeholder="비밀번호 입력"
                    autoComplete="current-password"
                  />
                </div>
                <div className="auth-actions">
                  <button
                    className="auth-primary-button"
                    type="button"
                    onClick={() => handleAuthSubmit('signIn')}
                    disabled={isAuthLoading || !isSupabaseConfigured}
                  >
                    로그인
                  </button>
                  <button
                    className="auth-secondary-button"
                    type="button"
                    onClick={() => handleAuthSubmit('signUp')}
                    disabled={isAuthLoading || !isSupabaseConfigured}
                  >
                    회원가입
                  </button>
                </div>
              </form>
            )}
            {!isSupabaseConfigured && (
              <p className="auth-message">.env에 VITE_SUPABASE_URL과 VITE_SUPABASE_ANON_KEY를 설정해주세요.</p>
            )}
            {authMessage && <p className="auth-message">{authMessage}</p>}
          </div>

          <div className="chat-topbar">
            <div>
              <div className="channel-title">
                {isDmMode ? <MessageCircle size={21} /> : <Hash size={21} />}
                <h2>
                  {isDmMode
                    ? selectedDmUser
                      ? getProfileDisplayName(selectedDmUser)
                      : 'DM 상대 없음'
                    : selectedChannel?.name ?? '채널 없음'}
                </h2>
              </div>
              <p>
                {isDmMode
                  ? selectedDmUser
                    ? `${getProfileDisplayName(selectedDmUser)}님과의 1:1 DM 대화방입니다.`
                    : '왼쪽 사용자 목록에서 DM 상대를 선택해주세요.'
                  : selectedChannel
                    ? selectedChannel.description || getChannelDescription(selectedChannel.name)
                    : '왼쪽에서 채널을 만들거나 Supabase channels 데이터를 확인해주세요.'}
              </p>
            </div>
            {isDmMode && selectedDmUser ? (
              <div className="dm-recipient" aria-label="선택된 DM 상대">
                <UserRound size={16} />
                <span>{selectedDmUser.email}</span>
              </div>
            ) : (
              <div className="online-summary" aria-label="온라인 사용자 수">
                <span className="presence-dot" aria-hidden="true" />
                <strong>{onlineUsers.length}</strong>
                <span>온라인</span>
              </div>
            )}
          </div>

          <div className={`message-list ${isDmMode ? 'dm-message-list' : ''}`} aria-label="메시지 목록">
            {isDmMode && currentMessages.length === 0 && (
              <div className="dm-empty-state">
                <MessageCircle size={24} />
                <strong>{selectedDmUser ? `${getProfileDisplayName(selectedDmUser)}님과의 DM` : 'DM 대화방'}</strong>
                <span>선택한 상대와 주고받는 실시간 DM 메시지가 여기에 표시됩니다.</span>
              </div>
            )}

            {currentMessages.map((message) => (
              <article
                className={`message-row ${message.isMine ? 'my-message' : 'other-message'}`}
                key={message.id}
              >
                {!message.isMine && (
                  <div className="avatar" aria-hidden="true">
                    {message.sender.slice(0, 1)}
                  </div>
                )}

                <div className="message-content">
                  <div className="message-meta">
                    <strong>{message.sender}</strong>
                    <time>{message.time}</time>
                  </div>
                  <div className="message-bubble">
                    {message.imageUrl && !brokenImageIds.has(message.id) && (
                      <img
                        className="message-image"
                        src={message.imageUrl}
                        alt="업로드된 이미지"
                        onError={() => handleMessageImageError(message.id)}
                      />
                    )}
                    {message.imageUrl && brokenImageIds.has(message.id) && (
                      <a className="message-image-fallback" href={message.imageUrl} target="_blank" rel="noreferrer">
                        이미지를 불러오지 못했습니다
                      </a>
                    )}
                    {message.text && <p>{message.text}</p>}
                  </div>
                </div>
              </article>
            ))}
          </div>

          <form className="composer" onSubmit={handleSendMessage}>
            <label className="image-upload-button" htmlFor="message-image">
              <Image size={18} />
              <span>{selectedImageFile ? selectedImageFile.name : '이미지'}</span>
            </label>
            <input
              id="message-image"
              ref={imageInputRef}
              className="image-upload-input"
              type="file"
              accept="image/*"
              onChange={handleImageChange}
              disabled={(isDmMode ? !selectedDmUser : !selectedChannel) || isMessageSending}
            />
            <input
              value={messageText}
              onChange={(event) => {
                setMessageText(event.target.value);
                if (messageError) setMessageError('');
              }}
              placeholder={
                isDmMode
                  ? selectedDmUser
                    ? `${getProfileDisplayName(selectedDmUser)}님에게 메시지`
                    : 'DM 상대를 먼저 선택해주세요'
                  : selectedChannel
                    ? `${selectedChannel.name}에 메시지 입력`
                    : '채널을 먼저 선택해주세요'
              }
              aria-label="메시지 입력"
              disabled={(isDmMode ? !selectedDmUser : !selectedChannel) || isMessageSending}
            />
            <button
              className="send-button"
              type="submit"
              disabled={(isDmMode ? !selectedDmUser : !selectedChannel) || isMessageSending}
            >
              <Send size={18} />
              전송
            </button>
            {isMessageSending && (
              <p className="upload-state">
                {selectedImageFile ? '이미지 업로드 중...' : '메시지 전송 중...'}
              </p>
            )}
            {messageError && <p className="form-error">{messageError}</p>}
          </form>
        </section>

        <aside className="user-panel" aria-label="채널별 온라인 사용자">
          <div className="panel-header">
            <div>
              <h2>Online</h2>
              <span>{selectedChannel?.name ?? '채널'} 접속자</span>
            </div>
            <span className="online-count">{onlineUsers.length}</span>
          </div>

          {onlineUsers.length > 0 ? (
            <div className="user-list">
              {onlineUsers.map((onlineUser) => (
                <div className="user-item" key={onlineUser.id}>
                  <div className="presence-wrap">
                    <div className="avatar" aria-hidden="true">
                      {getPresenceDisplayName(onlineUser).slice(0, 1).toUpperCase()}
                    </div>
                    <span className="presence" aria-label="온라인" />
                  </div>
                  <div>
                    <strong>{getPresenceDisplayName(onlineUser)}</strong>
                    <span>{onlineUser.email || '온라인'}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="channel-state">현재 이 채널에 온라인 사용자가 없습니다.</p>
          )}

          <div className="supabase-note">
            <span>Presence</span>
            <p>선택한 채널에 접속 중인 사용자만 표시됩니다.</p>
          </div>
        </aside>
      </main>
    </div>
  );
}

export default App;
