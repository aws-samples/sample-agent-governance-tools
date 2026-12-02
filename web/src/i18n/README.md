# Display language

Agora uses `next-intl` with English and Korean translation catalogs in
`web/messages/en` and `web/messages/ko`.

- English is the first-visit default, regardless of the browser's language.
- Users can select **English** or **한국어** on the sign-in page, portal header,
  or administrator sidebar. The selection is stored in the `agora_locale`
  cookie and applies after refreshing the server-rendered view.
- URLs do not include a locale prefix.
- User-provided asset names, code, identifiers and other stored data retain
  their original values.

`config.ts` defines supported locales and the locale cookie. `request.ts` selects
the server-rendered locale, and `messages.ts` loads the configured namespaces.
An explicit locale passed to a translation request takes precedence over the cookie.

Keep the same keys and ICU argument names in both catalogs. Check catalog
parity and message-code rendering from `web/`:

```sh
node --experimental-strip-types --test \
  src/i18n/catalogParity.test.ts src/i18n/forbiddenClaims.test.ts \
  src/lib/api/messageCode.test.ts src/lib/api/messageCodeWiring.test.ts
```
