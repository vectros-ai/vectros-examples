# Notes for coding assistants

A React app that calls Vectros from the browser. There is no server. Vectros docs for assistants: https://docs.vectros.ai/llms.txt

- **Never put a Vectros API key (`sk_…`, `ssk_…`) in this project.** Everything here ends up in the browser. The app gets a token per
  person through `src/vectros.ts`.
- **Access rules live in `blueprint/my-app.blueprint.yaml`, in `roles`.** Hiding a button protects nothing. To change who may do what,
  change the role.
- `dataScope: {}` means every record. `userId: ['${{ self.userId }}']` means the person's own. A request passes if one grant allows it.
- When `records:r` and `search:r` are limited to the person's own records, every list and search must pass their `userId`: set `ONLY_MINE`
  in `src/listings.ts`.
- Do not send `userId` when creating a record: Vectros sets it from the token.
- A change or delete of someone else's record answers `404`, not `403`.
- The blueprint and `src/listings.ts` name the same fields. Change them together. Then show the person the change and ask
  before you run `vectros blueprint apply`: it changes their account.
- **You may apply to test only after the person says yes to that run.** Then, with no terminal to answer the prompt, add `--yes`, and
  from the second apply on `--confirm-existing-principal`. A yes covers one run. **Apply to live only after a separate yes that names live.**
- If the apply stops and names `--confirm-sign-in-access`, the change lets new people sign in, or gives new sign-ups another role. Tell the
  person what it allows, and add the flag only if they agree.
- **Never widen access silently.** Before you add an action to a role, widen a `dataScope`, put `null` in one, or change `selfSignupPolicies`, say in
  plain words who will be able to do what, and ask.
- Keep one entry in `selfSignupPolicies`. This app sends no `signup_type`, so a second entry breaks sign-up.
- Every `vectros` command that changes something in test or live needs `--tenant test` or `--tenant live`. Use `test`, unless the person said yes to live. A command that only reads uses live when
  you name none, so name `test` there too.
- `vectros access revoke` asks you to type the id again. With no terminal it needs `--force`. Use `--force` only when the person told you who
  to remove.
- Check a blueprint edit without an account:
  `vectros blueprint validate blueprint/my-app.blueprint.yaml --set auth0Domain=x.us.auth0.com --set auth0Audience=x`
- Check the code: `npm run build` and `npm test`.
- `contextId`, `typeName`, and the issuer's `issuer`, `jwksUri` and `audience`, cannot be changed after the first apply. Settle them before it.
- A new record is in lists at once and in search after a few seconds. After a write, reload the list, not a search.
