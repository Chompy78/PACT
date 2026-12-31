# Content Security Policy for the tool pages

Added 2026-12-31 on `fix/storage-import-sw-reliability`. Applies to `tools/PACT-CharGen-Webtool.html`,
`tools/PACT-Live-Char-Sheet.html`, `tools/DM-Console.html` and `tools/characters.html`, as a
`<meta http-equiv="Content-Security-Policy">` tag straight after `<meta charset>`.

```
default-src 'self';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https://piuprrrnaotrtxucrtsb.supabase.co;
connect-src 'self' https://piuprrrnaotrtxucrtsb.supabase.co;
font-src 'self' data:;
media-src 'self' data: blob:;
object-src 'none';
base-uri 'self';
form-action 'self'
```

## Why each part

- `'unsafe-inline'` for scripts and styles: the three tools are single files with large inline scripts and
  inline `onclick=` handlers. Without it nothing runs. This means the policy does **not** stop an injected
  inline script; what it does is stop injected code sending data to, or loading code from, any other host
  (`connect-src`, `default-src`), and stop `<object>`/`<base>` tricks.
- The Supabase host is the one in `js/supabase-client.js` (`SUPABASE_URL`). It is needed for `connect-src` (API and
  auth) and `img-src` (signed character-image URLs from Storage, see `js/character-images.js`).
- `blob:` for images and media: character image preview and file export use `URL.createObjectURL`.
- No `unsafe-eval`: the app and the vendored `supabase-js-2.110.2.js` use neither `eval` nor `new Function`.
- No CDN: nothing is loaded from `esm.sh` (only `index.html` has a `preconnect` hint to it, and `index.html`
  does not carry this policy).

## If you change the Supabase project or add a host

Change `SUPABASE_URL` and this policy together, in all four pages. A missing host shows up as "Refused to
connect" in the browser console and as a dead cloud feature, not as a page error. If realtime channels are ever used,
add `wss://<project>.supabase.co` to `connect-src`.

## What was and was not tested

Tested headless (`testing/scripts/reliability-e2e.mjs`, section 3): all four pages load, render, export a blob,
decode a `data:` image, run an inline handler and raise no violation, and a request to a foreign host is blocked.
Not tested: a real signed-in session against live Supabase (login redirect, signed image URLs, Storage uploads),
and real phones. Not covered: `index.html`, `login.html`, `404.html` and the Players Guide carry no policy.
If a signed-in feature goes quiet after a deploy, look for "Content Security Policy" in the console first and
revert the meta tag.
