# Hanyang LMS MCP Server

An MCP (Model Context Protocol) server that connects Claude — or any MCP client — to **Hanyang University's LMS**: the Canvas instance at `learning.hanyang.ac.kr` plus the school's **LearningX** extensions (weekly lessons, lecture materials, attendance/progress).

It runs as a personal server on **Cloudflare Workers**, protected by OAuth 2.1 (PKCE, dynamic client registration) and an owner password.

> 한양대 LMS(Canvas + LearningX)를 Claude 등 MCP 클라이언트에 연결하는 개인용 서버입니다. 한국어 설치 안내는 [SETUP_KO.md](SETUP_KO.md)를 보세요.

## Why

Most Korean universities run Canvas with custom LTI extensions (LearningX). Generic Canvas integrations can't see the weekly-lesson pages, lecture-material library or attendance data that students actually live in. This server fills that gap so a student can ask things like *"what's due this week?"* or *"summarize the week-12 lecture PDF"* with real course context.

## Features (33 tools)

| Area | Tools |
|---|---|
| Courses & overview | `list_courses`, `get_course_overview`, `get_upcoming`, `check_course_changes`, `get_me` |
| Assignments & grades | `list_assignments`, `get_my_submission`, `get_my_feedback`, `get_my_grades`, `list_quizzes` |
| Announcements & messages | `list_announcements`, `list_inbox`, `read_conversation`, `list_discussions`, `read_discussion`, `list_my_groups` |
| Calendar | `list_calendar_events` |
| Modules & pages | `list_modules`, `list_module_items`, `list_course_pages`, `get_course_page` |
| Files | `list_course_files`, `read_course_file`, `read_course_file_images`, `get_download_link` |
| LearningX | `list_weekly_items`, `read_weekly_file`, `read_weekly_file_images`, `list_learningx_resources`, `read_learningx_file`, `read_learningx_file_images` |
| Submission (gated) | `prepare_submission`, `confirm_submission` |

File readers extract text and images from PDF, PPTX and DOCX (size-limited).

## Security model

- **Secrets live only in Worker secrets** (`CANVAS_TOKEN`, `OWNER_PASSWORD`). Nothing sensitive is in this repository.
- The school token is attached **only** to an allow-list of read endpoints on the school origin; redirects to other hosts abort instead of forwarding the token.
- LearningX credentials are minted through the school's official signed LTI launch, cached briefly, and never logged.
- OAuth consent redirects are restricted to `claude.ai`, `claude.com`, `chatgpt.com`, `chat.openai.com`.
- **Submission requires two steps**: `prepare_submission` builds a draft, and `confirm_submission` must be called only after the user explicitly approves. Quizzes and exams are not supported.
- Authorization headers, tokens, LMS responses and passwords are never logged.

This is a **personal** server: each student deploys their own Worker with their own token. Do not share your connection password.

## Quick start

```bash
npm ci
cp wrangler.example.jsonc wrangler.jsonc   # fill in PUBLIC_URL and KV id
npx wrangler kv namespace create OAUTH_KV
npx wrangler secret put CANVAS_TOKEN       # LMS → Settings → New access token
npx wrangler secret put OWNER_PASSWORD     # 32+ random characters
npm run build && npx wrangler deploy
```

Then add `https://<your-worker>.workers.dev/mcp` as a custom connector in Claude.

## Development

```bash
npm ci
npm test        # builds, then runs 42 tests (no real school token needed)
```

Tests use fixtures and Miniflare; they never contact the real LMS.

## Status

Early-stage, built for Hanyang University. The LearningX weekly-lesson API is undocumented, so some field mappings are inferred. Contributions that generalize it to other Canvas/LearningX schools are welcome.

## License

MIT. Third-party licenses: see [THIRD_PARTY.md](THIRD_PARTY.md).
