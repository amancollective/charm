<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/charm-logo-on-dark.svg">
    <img src="assets/brand/charm-logo.svg" alt="Charm" width="260">
  </picture>
</p>

<p align="center"><b>Every DM answered in a minute, and booked while they're still interested.</b><br>Charm is an appointment setter for Instagram and WhatsApp messages. It answers new leads in seconds with your own script, asks your qualifying questions, books the call into a time you're really free, and hands anything tricky to a person. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/charm/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#connect-instagram-and-whatsapp">Connect Meta</a> ·
  <a href="#settings">Settings</a>
</p>

![Charm's dashboard: a WhatsApp conversation where a lead answers two questions and books Thursday at 2:30 PM with Coach Maya, next to a list of conversations, three of which need a person.](docs/example.png)

## What it does

A lead messages your Instagram or WhatsApp at 11 at night. By the time anyone sees it, they've moved on. Charm answers straight away, in your words:

1. **Greets them and asks your questions.** Two or three, such as their goal and whether they've worked with a coach before. A question can be free text or a choice, with buttons on WhatsApp and quick replies on Instagram.
2. **Offers the call** to leads who fit, with two times that are free: inside your hours, not already booked, and not busy on your own calendar if you link it.
3. **Books it.** The lead gets the day and time, the booking shows in the dashboard with their answers, and it can go straight into your own calendar.
4. **Hands over to you** when the lead asks about price, refunds, health or anything else on your list, when it doesn't follow their answer twice, or when they ask for a person. It tells the lead you'll reply, and the conversation waits for you under **Needs you**.

**What it doesn't do.** Charm doesn't write replies with AI. Every message it sends is one you wrote in the script, with the lead's choice of time filled in, so it never says something you didn't mean. It answers people who message you first; it doesn't send cold messages. Meta lets a business reply for 24 hours after the lead's last message, so after that Charm, and you through the dashboard, can't send until they write again. It books into Charm's own calendar and reads your busy times from an iCal address; it doesn't write into Google Calendar or Outlook, but you can add Charm's calendar to either.

**It's honest with leads.** If someone asks whether they're talking to a bot, Charm says it's an automated assistant and asks if they'd like a person instead. "Stop" stops it for good. You can change those words, but not turn them off.

**Tested how.** The script, the booking and the Meta webhooks are tested in [test/](test/) against a pretend Meta API that sends and answers the way Meta's documentation describes. **It hasn't been run against a real WhatsApp or Instagram account yet.** Try it with a test number first, and please [open an issue](https://github.com/amancollective/charm/issues) with what you find.

[Try the demo](https://amancollective.github.io/charm/app/). It runs the real code in your browser, with three made-up businesses. Message Coach Maya as a new lead, answer the questions and pick a time, then ask "how much is it?" and watch it hand over.

## For agencies

One Charm can run many businesses, each with its own script, hours, channels and calendar. Give each client their own **client view**, a private link where they can read their conversations and bookings without signing in or changing anything. Set **Dashboard name** to your agency's name, and Charm isn't named on what your clients see.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Charm has no other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/charm.git
cd charm
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer. Meta can't reach your own computer, so to get real messages, put Charm on a server.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `CHARM_PUBLIC_URL` to the address Render gives you (or your own domain) and `META_APP_SECRET` to your Meta app's secret. Your businesses and conversations are kept on a disk, which needs one of Render's paid plans. Sign in with the `CHARM_PASSWORD` that Render made for you, under **Environment**, where you'll also find the `CHARM_VERIFY_TOKEN` to give Meta.

**With Docker:**

```bash
docker build -t charm .
docker run -d -p 8080:8080 -v charm-data:/data \
  -e CHARM_PASSWORD='choose-a-long-password' \
  -e CHARM_PUBLIC_URL='https://charm.yourcompany.com' \
  -e META_APP_SECRET='from your Meta app' \
  -e CHARM_VERIFY_TOKEN='any long random words' \
  charm
```

Put it on `https` behind your usual proxy (set `CHARM_TRUST_PROXY=1` if the proxy is on another machine).

## Connect Instagram and WhatsApp

Both go through one app at [developers.facebook.com](https://developers.facebook.com). Make an app for a business, then:

**Webhooks.** For each product, set the callback address to `https://<your Charm>/webhooks/meta`, the verify token to your `CHARM_VERIFY_TOKEN`, and subscribe to the **messages** field. Charm checks every webhook is signed with your app secret (`META_APP_SECRET`, from **App settings**, then **Basic**), and turns down any that aren't. If your Instagram product shows its own app secret, set it as `INSTAGRAM_APP_SECRET` too.

**WhatsApp.** Add the **WhatsApp** product and a business phone number. In Charm, under **Businesses and scripts**, connect WhatsApp with the number's **phone number id** (not the phone number itself) and an access token that can send messages for it. Meta's temporary token stops working after a day, so use a system user's token from Business Settings.

**Instagram.** Use an Instagram professional account and add **Instagram**, with **Instagram API with Instagram Login**. Connect it in Charm with the account's id and its access token, which needs permission to manage messages. Turn on **Allow access to messages** in the Instagram app's settings, under **Messages and calls**.

Charm checks each token when you connect it, and keeps it encrypted. Until Meta reviews your app, it only lets your app message the people listed as its testers; Meta's review is what lets it answer anyone.

**Your calendar (optional).** Paste your calendar's private iCal address, such as Google Calendar's **Secret address in iCal format**, and Charm won't offer times you're busy. Charm's own calendar of bookings has its own private address under each business, to add to Google Calendar, Outlook or Apple Calendar.

## The script

Each business has one script. Use `{host}` for who the calls are with, and `{when}` for the booked time.

| Part | Example |
| --- | --- |
| First words | Thanks for reaching out! |
| Questions | So I point you the right way, what's your main goal right now? Then: Have you worked with a coach before? (No, first time / Yes) |
| The offer | Then the program's a good fit. Want a free 15-minute call with {host}? |
| When booked | Booked. {host} will call you {when}. Reply here if anything changes. |
| When it hands over | Good question. I'll get {host} to answer that personally. |
| Words that hand over | price, cost, how much, refund, injury, pain, medical |

Mark an answer to a choice as not a fit, and leads who pick it get a kind no instead of the offer. The hours say which days and times calls can be booked, how long they are, and your time zone; Charm offers times from 2 hours ahead to 10 days out. A lead can ask for another time twice before Charm asks you to suggest one.

When you reply yourself from the dashboard, Charm steps back from that conversation until you hand it back. If you reply from the Instagram app instead, Charm sees that too and steps back. WhatsApp doesn't tell Charm about replies sent from another app, so on WhatsApp, take over in the dashboard first.

## Settings

| Setting | What it does |
| --- | --- |
| `CHARM_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Charm runs on. |
| `CHARM_PUBLIC_URL` | The `https` address Meta reaches Charm at. Used to show you the webhook and calendar addresses. |
| `META_APP_SECRET` | Your Meta app's secret, to check webhooks. Without it, Charm turns down every webhook. |
| `INSTAGRAM_APP_SECRET` | Optional. The Instagram product's own app secret, if it has one. |
| `CHARM_VERIFY_TOKEN` | Any long random words. You give the same words to Meta when you set up the webhook. |
| `CHARM_SECRET` | Optional. Encrypts tokens and signs sign-ins. Set a long random value; without it Charm makes one and keeps it in the data folder. |
| `META_GRAPH_VERSION` | Optional. The Graph API version to use, such as `v25.0`. |
| `CHARM_DATA_DIR` | Where your businesses and conversations are kept. Default `./data`. |
| `CHARM_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**What's kept.** In the data folder, `charm.json` holds your businesses and scripts, the last 200 messages of each conversation, the leads' names and answers, bookings, and the access tokens, encrypted. Keep the folder private. Leads' messages are personal information: tell them in your privacy notice that you use an automated assistant.

## Making changes

```bash
npm test        # the script, booking and webhooks, against a pretend Meta API
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). If you've run Charm against a real WhatsApp or Instagram account, an issue saying what worked is very welcome.

## Want help?

Charm is made by **Aman Dudeja**. If you'd like it set up for your business or your clients, or a script written for you, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Charm is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's businesses and people are made up. Instagram and WhatsApp are trademarks of Meta; Charm isn't made by Meta or connected with it. The Charm name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
