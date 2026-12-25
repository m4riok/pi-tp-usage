# pi-tp-usage

Shows Vercel Token Pass subscription usage and reset countdowns in Pi.

## Install

Requires Node.js 22.19 or newer. Tested with Pi 1.11.0.

```bash
pi install npm:@m4riok/pi-tp-usage
```

In Pi, add a Vercel AI Gateway API key through `/login` or set `AI_GATEWAY_API_KEY`. The usage request reads `GET https://ai-gateway.vercel.sh/v1/credits` with that credential; it does not send a model request.

## Usage

The footer appears only on Vercel AI Gateway models and hides when switching to another provider. Manual usage commands and settings work on any model.

Run `/usage` to open the settings menu. By default, the footer shows 5-hour and monthly usage as percentage remaining in the default format and refreshes after each turn. Unknown or unavailable values appear as `?%` and `?`; Token Pass Plus has no 5-hour window, so its 5-hour fields stay unknown. A team without an active Token Pass reports an error. Poll mode refreshes while a Vercel AI Gateway model is selected, even without user turns. Set **Poll interval (min)** in the menu to a whole number of minutes (default: 1).

```text
/usage refresh
/usage format default
/usage format compact
/usage 5h on
/usage 5h off
/usage monthly on
/usage monthly off
/usage percent remaining
/usage percent used
/usage update turn
/usage update poll
/usage interval <minutes>
```

`/usage format`, `/usage 5h`, and `/usage monthly` open selectors. `/usage refresh` bypasses the local cache. Settings persist under `piTpUsage` in Pi's `settings.json`.

If `pi-openai-tweaks` is also loaded, Pi numbers the duplicate commands as `/usage:1` and `/usage:2`. Use command completion to find the one described as Vercel Token Pass usage.

### Rate-limit limitation

When Vercel AI Gateway returns HTTP 429 with a usable `Retry-After` header in poll mode, automatic polling resumes at the first scheduled poll at or after that deadline. If the header is missing or unusable, the extension continues at the configured interval; it cannot know when Vercel AI Gateway will accept another request. This pause applies only to automatic updates in poll mode. Manual `/usage refresh` and turn-mode updates can still receive HTTP 429.

## Development

From the repository root:

```bash
npm ci
npm run check
npm test
pi -e .
```
