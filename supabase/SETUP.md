# Turn on sharing + comments (about 5 minutes)

Sharing stores a published copy of a booth, its artwork, and stakeholder comments in a free Supabase project.

1. **Create the project.** Go to https://supabase.com, sign in, **New project**. Name it e.g. `gigadat-booth-builder`, pick a region near you (Canada Central if available), set any database password (you won't need it again), and wait for it to finish provisioning.
2. **Run the setup SQL.** In the project: **SQL Editor → New query**, paste the full contents of [`setup.sql`](./setup.sql), click **Run**. It should end with "Success. No rows returned". It's safe to run again later.
3. **Copy two values.** **Project Settings → API** (or **API Keys**):
   - **Project URL**, e.g. `https://abcdefghijkl.supabase.co`
   - the **anon** key (newer projects call it the *publishable* key)
4. **Paste them** into [`src/config.js`](../src/config.js):
   ```js
   export const SUPABASE_URL = 'https://abcdefghijkl.supabase.co';
   export const SUPABASE_ANON_KEY = 'eyJ...';
   ```
5. Reload the app, click **Share → Publish booth**, and copy the link.

## Hosting the shared link

The stakeholder link is the same app with `?s=<booth-id>` on the end, so the app has to be reachable by them. Put the folder on any static host (Netlify, Vercel, Cloudflare Pages, GitHub Pages, S3 …). `localhost` links only work on your own computer.

## Things worth knowing

- **Who can see a booth:** anyone with the link (the id is an unguessable UUID). There's no login; commenters just type a name.
- **Who can update a link:** only a project file that holds the booth's edit key. The key is created on first publish and stored inside the project (autosave and `.booth.json`). Anyone you send that `.json` to can publish updates to the same link, so share the link, not the file, with stakeholders.
- **Comments can't be deleted from the app.** Remove spam or mistakes in the Supabase **Table Editor → comments**.
- **Abuse:** the anon key can upload images to the `booth-images` bucket and publish new booths. That's fine for an internal tool; if you ever expose it widely, add rate limits or require login.
- **LED-screen videos** are stored in the same `booth-images` bucket (MP4/WebM, up to 50 MB per file on the free plan; the app limits each to 25 MB). If you ran an earlier version of `setup.sql`, run the new one again so the bucket accepts video files.
- **Free tier** (500 MB database, 1 GB storage) is far more than this needs. Projects on the free plan pause after a week of no activity; just click *Restore* in the dashboard.
