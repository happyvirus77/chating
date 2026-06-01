# Deployment Checklist

## Local Build

- Run `npm.cmd run build` on Windows PowerShell.
- Run `npm.cmd run preview` to check the production build locally.
- Keep `.env` local only. Do not commit Supabase keys.

## GitHub Pages

`vite.config.js` reads `VITE_BASE_PATH`.

- User/organization site: use `/`.
- Project site: use `/<repository-name>/`.

Example:

```powershell
$env:VITE_BASE_PATH='/your-repo-name/'
npm.cmd run build
```

## Required Environment Variables

```env
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
```

## Supabase Tables

The app expects these public tables and columns:

```sql
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  username text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  content text,
  image_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.direct_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete cascade,
  receiver_id uuid not null references auth.users(id) on delete cascade,
  content text,
  image_url text,
  created_at timestamptz not null default now()
);
```

## Realtime

Enable Realtime replication for:

- `messages`
- `direct_messages`

In Supabase Dashboard: Database -> Replication -> enable the tables.

## Storage

Create a public Storage bucket:

- Bucket name: `chat-images`
- Public access: enabled

Recommended upload policy:

```sql
create policy "Authenticated users can upload chat images"
on storage.objects for insert
to authenticated
with check (bucket_id = 'chat-images');

create policy "Anyone can view chat images"
on storage.objects for select
to public
using (bucket_id = 'chat-images');
```

## RLS Policy Checklist

Enable RLS on all app tables.

Minimum policy shape:

- `profiles`: authenticated users can read profiles; users can insert/update their own profile.
- `channels`: authenticated users can read and create channels.
- `messages`: authenticated users can read channel messages and insert their own messages.
- `direct_messages`: users can read rows where they are `sender_id` or `receiver_id`; users can insert rows where `sender_id = auth.uid()`.

Example DM policies:

```sql
alter table public.direct_messages enable row level security;

create policy "Users can read their direct messages"
on public.direct_messages for select
to authenticated
using (sender_id = auth.uid() or receiver_id = auth.uid());

create policy "Users can send direct messages"
on public.direct_messages for insert
to authenticated
with check (sender_id = auth.uid());
```

## Feature Checklist

- Auth: login and signup work with Supabase Auth.
- Profiles: signup creates a profile row.
- Channels: duplicate names are blocked and creator `user_id` is saved.
- Channel messages: text and image messages insert into `messages`.
- Realtime channel messages: `messages` INSERT events appear without refresh.
- Images: files upload to `chat-images` and `image_url` renders a preview.
- Presence: online users are shown per selected channel.
- DM user list: loads from `profiles`, excluding the current user.
- DM messages: `direct_messages` INSERT events are shown for the selected counterpart.
- Responsive UI: desktop has sidebar/chat/online panel; smaller screens stack panels.
- Error/loading UI: auth, channels, profiles, message send, uploads, and empty states are visible.

## Recommended Component Split

`App.jsx` is now feature complete but large. For maintainability, split it into:

- `components/AuthPanel.jsx`
- `components/ChannelSidebar.jsx`
- `components/DirectMessageList.jsx`
- `components/ChatPanel.jsx`
- `components/OnlineUsersPanel.jsx`
- `lib/supabaseQueries.js`
- `lib/messageFormatters.js`
