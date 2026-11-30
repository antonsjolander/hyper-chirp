# Hyper Chirp API

A Twitter-like REST API built with Next.js and Supabase for Hyper Island students to use in their class projects.

## Features

- 📝 Create chirps (max 280 characters)
- ❤️ Like chirps (atomic counter)
- 🔍 Search and filter by tag
- 😊 Sentiment tagging (Positive, Negative, Neutral, Chaotic)
- 🎭 Anonymous chirps with funny aliases
- 🌐 CORS-enabled for cross-origin requests
- 🏥 Health check endpoint

## Tech Stack

- **Framework:** Next.js 15 (App Router, TypeScript)
- **Database:** Supabase (PostgreSQL with REST API)
- **Styling:** Tailwind CSS
- **Deployment:** Vercel-ready

## Setup

### 1. Create a Supabase project

1. Go to [supabase.com](https://supabase.com) and create a new project
2. Go to SQL Editor in your Supabase dashboard
3. Run the SQL from `supabase/migrations/0001_posts.sql`
4. Run the SQL from `supabase/migrations/0002_increment_likes_invoker.sql`
5. (Optional) Run `supabase/migrations/seed.sql` for test data

### 2. Configure environment variables

Create `.env.local` in the project root:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-here
```

You can find these values in your Supabase Dashboard under Settings → API.

### 3. Install and run

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to see the API documentation.

## API Endpoints

### GET /api/chirps

Fetch chirps, sorted by newest first.

**Query parameters:**
- `tag` - Filter by exact tag
- `limit` - Number of chirps (1-100, default 50)
- `search` - Search in content (case-insensitive)

**Example:**
```javascript
fetch('/api/chirps?tag=nextjs&limit=20')
  .then(res => res.json())
  .then(data => console.log(data));
```

### POST /api/chirps

Create a new chirp.

**Request body:**
```json
{
  "author_name": "Anna Svensson",
  "content": "My first chirp!",
  "author_avatar": "https://example.com/avatar.jpg",
  "tag": "nextjs",
  "sentiment": "Positive",
  "is_anonymous": false
}
```

**Required fields:**
- `author_name` (string, non-empty)
- `content` (string, 1-280 characters)

**Optional fields:**
- `author_avatar` (string)
- `tag` (string)
- `sentiment` ("Positive" | "Negative" | "Neutral" | "Chaotic")
- `is_anonymous` (boolean) - If true, replaces author_name with a funny alias

### POST /api/chirps/[id]/like

Like a chirp (atomic +1).

**Example:**
```javascript
fetch('/api/chirps/123e4567-e89b-12d3-a456-426614174000/like', {
  method: 'POST'
}).then(res => res.json());
```

### POST /api/sentiment

The demo classifies one chirp. The class code works on 1 December 2026, Europe/Stockholm time. Absent students should ask the teacher on Slack for a separate make-up code, valid 1–6 December. Send either code in the same `X-Class-Code` header, with only `content` containing 1–280 characters. The server chooses Jev and the sentiment question.

```javascript
const response = await fetch('https://hyperchirp.vercel.app/api/sentiment', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Class-Code': classCode
  },
  body: JSON.stringify({ content: 'I loved the workshop!' })
});
const result = await response.json();
if (!response.ok) throw new Error(result.error);
console.log(result.sentiment, result.confidence);
```

A successful response is `{ "sentiment": "Positive", "confidence": 0.9 }`. The sentiment is `Positive`, `Negative`, `Neutral`, or `Chaotic`. Confidence ranges from 0 to 1 and expresses the model's uncertainty. A prediction can be wrong.

Classification alone does not save or change a chirp. Pass the returned `sentiment` to `POST /api/chirps` when creating a chirp to persist its label.

The endpoint returns `400` for invalid input, `401` for a wrong access code, `403` outside the supplied code's access window, `413` for a body larger than 4096 bytes, `415` for a content type other than JSON, `429` for the shared limit or a concurrent counter update, `502` for provider errors, and `503` when disabled or configuration/storage is unavailable. A busy `429` includes `Retry-After: 1`.

#### Teacher setup

1. Add your Vercel AI Gateway key as `TYPESAFE_API_KEY`, a temporary `SENTIMENT_CLASS_CODE`, and an optional distinct `SENTIMENT_MAKEUP_CODE` to the Hyper Chirp Production environment. The Gateway variable name is retained for this deployment. Keep the Gateway key server-side and distribute the make-up code privately on Slack. Without a make-up code, class-day access still works.
2. Connect the private `hyper-chirp-sentiment-budget` Blob store to Production.
3. Create `sentiment/2026-12-01.json` in that store containing `{ "remainingRequests": 1000 }`. Leave the counter in place across deployments.
4. Set `SENTIMENT_ENABLED=true` and deploy. Setting it to `false` and redeploying turns off the endpoint.

Both codes open at 2026-11-30 23:00 UTC, the start of 1 December in Stockholm. The class code closes at 2026-12-01 23:00 UTC. The make-up code closes at 2026-12-06 23:00 UTC, the end of Sunday 6 December in Stockholm. End times are excluded. The make-up code does not extend the class code's window.

Both codes use the same counter and share 1,000 total attempts; there is no separate make-up allowance or counter reset. Before every provider attempt, an uncached read and conditional Blob write reserve a call. Competing writes fail closed, and failed provider calls still consume their slot. The endpoint makes one request with the pinned `typesafe-ai/jev-1.14.0` model through `https://ai-gateway.vercel.sh/typesafe/v1/systemone` and does not retry or enable long context.

At the [published Gateway model price](https://vercel.com/ai-gateway/models/jev), 1,000 requests at the model’s full 32,000-token context cost less than $1.35 in inference fees. This conservative ceiling fits the approved $5 class budget. Gateway spending budgets are soft caps, so the endpoint enforces its own shared call counter. Other traffic on the Gateway account and Vercel hosting/storage costs are separate. Do not replenish or reset the class counter while the demo is running. The [Gateway TypeSafe API documentation](https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe) describes the provider request and response format.

### GET /api/health

Check if the API and Supabase are available.

**Response:**
```json
{
  "ok": true,
  "supabase": "reachable",
  "latencyMs": 45
}
```

## Database Schema

```sql
CREATE TABLE posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  author_name text NOT NULL,
  author_avatar text,
  content text NOT NULL,
  tag text,
  likes int NOT NULL DEFAULT 0,
  sentiment text CHECK (sentiment IN ('Positive', 'Negative', 'Neutral', 'Chaotic')),
  is_anonymous boolean NOT NULL DEFAULT false,
  CONSTRAINT content_length CHECK (char_length(trim(content)) > 0 AND char_length(content) <= 280)
);

CREATE INDEX idx_posts_created_at ON posts (created_at DESC);
CREATE INDEX idx_posts_tag ON posts (tag) WHERE tag IS NOT NULL;
```

## Deploy to Vercel

1. Push code to GitHub
2. Import project in Vercel
3. Add environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
4. Deploy!

## Testing

Run tests:
```bash
npm test
```

Run linting:
```bash
npm run lint
```

Build the project:
```bash
npm run build
```

## Error Messages

The API returns friendly error messages in English:

```json
{
  "error": "content can be at most 280 characters (you sent 312)",
  "field": "content"
}
```

## Anonymous Aliases

When `is_anonymous: true` is used, a random funny alias is chosen from a list:
- The Coffee Machine on Floor 3
- VS Code
- The Broken Projector
- Someone in the Slack Channel
- Stack Overflow
- Merge Conflict
- Undefined
- ...and many more!

## License

This is an educational project for Hyper Island. Feel free to use it in your class projects!
