# A web app where people sign up

A small, complete web app on [Vectros](https://vectros.ai). People sign themselves up, everyone reads and searches every listing, and
only the owner changes or deletes one. It has no server and no API key: the browser calls Vectros with a short-lived token for the
signed-in person, and Vectros enforces the rules.

Copy it, rename `listing`, and make it yours.

> **Anyone who can sign in through your Auth0 application becomes a member and can read every listing.** For a private or
> invitation-only app, change the blueprint first: [Change who can do what](#change-who-can-do-what).

## What you need

- Node.js 22.22 or later
- A [Vectros account](https://vectros.ai), with the Terms accepted in the developer portal, and the CLI: `npm install -g @vectros-ai/cli`
- A free [Auth0](https://auth0.com) account, for sign-in. Another provider works too: see [Use another sign-in provider](#use-another-sign-in-provider).
  For health data, first check that your agreement with the provider covers it. You also need a
  [Business Associate Agreement](https://vectros.ai/baa) with Vectros before you send it protected health information. An account owner
  signs the agreement in the developer portal, on the Pro plan and above.

## Run it

### 1. Get the code

```bash
npx degit vectros-ai/vectros-examples/web-app my-app
```

```bash
cd my-app
npm install
cp .env.example .env.local
```

### 2. Set up Auth0

In the [Auth0 dashboard](https://manage.auth0.com):

1. **Applications → APIs → Create API.** Set the identifier to `my-app-test`.
2. **Applications → Applications → Create Application**, type **Single Page Application**. In its settings:
   - Allowed Callback URLs: `http://localhost:5173/callback`
   - Allowed Logout URLs: `http://localhost:5173`
   - Allowed Web Origins: `http://localhost:5173`
3. In the same application, open the **APIs** tab and turn on **User-delegated Access** for the API you created.

In `.env.local`, set `VITE_AUTH0_DOMAIN` and `VITE_AUTH0_CLIENT_ID` to the application's domain and client ID.

### 3. Set up Vectros

In the second command, replace `YOUR-TENANT.us.auth0.com` with the domain from step 2.

```bash
vectros login
```

```bash
vectros blueprint apply blueprint/my-app.blueprint.yaml --tenant test --set auth0Domain=YOUR-TENANT.us.auth0.com --set auth0Audience=my-app-test
```

This creates the record type, the role and the trusted sign-in in your test tenant. It ends with a one-time **challenge** value: you
need it next. Do not run the `vectros issuers verify` commands it prints: step 4 does that for you.

### 4. Prove the sign-in is yours

Vectros accepts no sign-in until you show that you control the Auth0 account. You do this once for test and once for live.

1. In Auth0, **Actions → Library → Create Action → Build from scratch**, trigger **Login / Post Login**. Paste this:

   ```js
   exports.onExecutePostLogin = async (event, api) => {
     api.accessToken.setCustomClaim('https://vectros.ai/claims/issuer_challenge', event.secrets.VECTROS_ISSUER_NONCE);
   };
   ```

2. Under the key icon, add a secret named `VECTROS_ISSUER_NONCE` with the challenge value. Click **Deploy**.
3. **Actions → Triggers → post-login**: drag the Action into the flow and click **Apply**.
4. Stop `npm run dev` if it is running. Run this, open the address it prints, and sign in:

   ```bash
   npm run verify-sign-in
   ```

The challenge is valid for 7 days. When it says the issuer is active, the Action has done its job. Keep it if you plan to go live: you use it again there.

### 5. Start it

```bash
npm run dev
```

Open http://localhost:5173, sign up and add a listing. To see the rules at work, sign in as someone else in a private window: you can
read the listing, but not change it.

## Put it online

Live is a separate tenant with its own data, so it needs its own Auth0 API.

First get your site's address from a web host. Run `npm run build`, which writes the site to `dist/`, then choose one:

- **No Git repository:** sign in to [Netlify](https://app.netlify.com) first, then drag the `dist` folder onto [Netlify Drop](https://app.netlify.com/drop).
- **A Git repository on Vercel:** import it. If visitors see a Vercel sign-in page, turn off **Deployment Protection** for production.
- **Another host:** it must answer every path with `index.html`.

People cannot sign in on the site until you finish the steps below.

1. In Auth0, create a second API with the identifier `my-app-live`, and turn on **User-delegated Access** for it, as in
   [Set up Auth0](#2-set-up-auth0). In the application's settings, next to the local addresses, add `https://YOUR-SITE/callback` to
   Allowed Callback URLs and `https://YOUR-SITE` to the other two lists.
2. Copy `.env.local` to `.env.production.local` and set `VITE_AUTH0_AUDIENCE=my-app-live`.
3. Apply the blueprint to live:

   ```bash
   vectros blueprint apply blueprint/my-app.blueprint.yaml --tenant live --set auth0Domain=YOUR-TENANT.us.auth0.com --set auth0Audience=my-app-live
   ```

4. Put the new challenge value in the Action's `VECTROS_ISSUER_NONCE` secret and deploy the Action again
   ([Prove the sign-in is yours](#4-prove-the-sign-in-is-yours)). Then run this and sign in:

   ```bash
   npm run verify-sign-in -- --tenant live --env .env.production.local
   ```

5. Publish the site with the live values. On Vercel, add the four `VITE_` variables to the project and deploy again. On another host, run
   `npm run build` again, which reads `.env.production.local`, and upload the new `dist`. On Netlify, drop it on the project's **Deploys** page:
   Netlify Drop would make a new site with another address.

If people can sign in with Google, replace Auth0's shared development keys with your own before you share the site: Auth0 shows how in the connection's settings.

Before you share the site, narrow where the page may send data. In `vercel.json` and `public/_headers`, replace `https:` after `connect-src 'self'`
with `https://YOUR-TENANT.us.auth0.com https://api.vectros.ai`. Then publish the site again. If you use Git,
commit the `package-lock.json` that `npm install` wrote, so every build uses the same packages.

## Look after your app

See who has joined, and remove someone:

```bash
vectros access list --context my-app --tenant live
```

```bash
vectros access revoke --principal usr_THEIR-ID --context my-app --tenant live
```

The person you removed cannot sign up again with the same sign-in, but an app they have open can keep working for up to an hour. Their listings stay. While sign-up is open, they can join again with another sign-in, as a new person.

Only the owner of a listing can delete it in this app. To let a moderator delete any listing, add a second role to the blueprint with
`records:rd:listing` and `dataScope: {}`, and grant that person both roles, because this command replaces the roles they had:
`vectros access grant --principal usr_THEIR-ID --context my-app --tenant live --role member --role moderator`. The app hides the Delete
button on other people's listings, so show it to moderators in `src/App.tsx`.

## What to know before you share it

- **With open sign-up, anyone who joins spends your account's credits**: every write and every search counts. Watch your usage, or make
  the app [invitation-only](#change-who-can-do-what).
- **Names are not checked.** A person can type any name on a listing. The record's `userId` is the proof of who wrote it.
- **Everyone who signs up can see the user id of each author.** It is a random id, not an email address.
- **The sign-in is kept in the browser's `localStorage`**, so people stay signed in. Any script that runs on your page could read it, so do not
  add scripts you do not trust.

## Make it yours

| File | What it holds |
|---|---|
| `blueprint/my-app.blueprint.yaml` | Your data, who may do what, and who may sign in |
| `src/listings.ts` | Every call to Vectros |
| `src/App.tsx` | The pages |
| `src/vectros.ts` | Sign-in and the client |

To add or change a field, edit the blueprint, apply it again, and change `src/listings.ts` to match. Check your edit first, without an account:

```bash
vectros blueprint validate blueprint/my-app.blueprint.yaml --set auth0Domain=x.us.auth0.com --set auth0Audience=x
```

### Change who can do what

The rules are the `member` role in the blueprint, not the buttons in the app.

- **Private to each person:** move `records:r:listing` and `search:r` from the first grant to the second. Leave `schemas:r` where it is.
  Then set `ONLY_MINE` to `true` in `src/listings.ts`: Vectros refuses a list or search that asks for more than the role allows.
- **Invitation only:** replace the three `selfSignupPolicies` lines with `selfSignupPolicies: []` and apply again. Deleting them is not
  enough: sign-up stays open. People who already joined stay, so do this before you go live or
  [remove them](#look-after-your-app). Then invite people, starting with yourself. Test and live need separate invitations. The link they get by email opens your site, and the invitation is accepted when they sign in:

  ```bash
  vectros identity invite --context my-app --role member --email person@example.com --accept-url https://YOUR-SITE/accept --tenant live
  ```

  While you build, use `--tenant test --no-send-email` instead of the last two options, and open `http://localhost:5173/accept?t=TOKEN`
  with the token it prints.

### Use another sign-in provider

Change the `issuers` block in the blueprint: its comments give the values for Firebase Authentication and Amazon Cognito. Then change
`src/vectros.ts`. Sign in with your provider's own library and pass its token to `exchangeSubjectToken` from
`@vectros-ai/react/core`. With Cognito, pass the ID token.

## When something fails

| What you see | What to check |
|---|---|
| Auth0: "Client is not authorized to access resource server" | **User-delegated Access** is off for this API (step 2). |
| Auth0: "Callback URL mismatch" | The address in the browser is not in Allowed Callback URLs. |
| `Token exchange failed: 404` | The sign-in is not verified yet (step 4), or `VITE_AUTH0_AUDIENCE` is not the audience you applied. |
| `Token exchange failed: 403` | The app is invitation-only and this person has not accepted an invitation, or their access was removed. |
| "The invitation was not accepted" | Sign in with the address it was sent to, and confirm that address with Auth0 first. If it has expired or was already used, send a new one. |
| A new listing is missing from search | It takes a few seconds to be searchable. The list shows it at once. |

## License

[Apache License 2.0](https://github.com/vectros-ai/vectros-examples/blob/main/LICENSE).
