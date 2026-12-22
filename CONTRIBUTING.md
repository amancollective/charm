# Contributing to Charm

Thanks for helping. Charm is for coaches, clinics, studios and the agencies that run their inboxes. Changes that keep it honest with leads (saying it's automated when asked, handing over to a person, never messaging after a stop) are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Charm uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # conversations, booking and the Meta webhooks, with a pretend Meta
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: Meta's webhook, the calendar feed, the client view and the dashboard. |
| `src/script.js` | Your script, and how Charm follows it and understands answers. |
| `src/slots.js` | Free times, busy calendars and the iCal feed. |
| `src/channels.js` | Instagram and WhatsApp: reading webhooks and sending replies. |
| `src/core.js` | Businesses, conversations, booking, hand-offs and the dashboard's routes. |
| `src/store.js` | Everything Charm keeps, in one file. |
| `src/sim.js` | Pretend leads, for the demo. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner, with a pretend Meta. |

## Guidelines

- **Your words only.** Every reply comes from the script; Charm never makes up an answer.
- **Honest.** It says it's automated when asked, and stops when someone says stop.
- **A person when it matters.** Anything it doesn't understand, or that you listed, goes to you with the whole conversation.
- **No dependencies.** Charm uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
