# Vectros CLI walkthrough

A short tour of the official Vectros CLI,
[`@vectros-ai/cli`](https://www.npmjs.com/package/@vectros-ai/cli) — manage API
keys, application contexts, access, stored agents, and apply blueprints from your terminal.

Unlike the SDK examples (which authenticate with an API key), the CLI signs you
in interactively, so this is a guided walkthrough rather than an automated suite.

## Install and sign in

```bash
npm install -g @vectros-ai/cli
vectros login          # opens your browser to sign in
```

## A quick tour

```bash
vectros whoami         # the identity you're signed in as
vectros key list       # the API keys in your default context (--context <id> for another, --all-contexts for the whole account)
vectros context list   # your application contexts
```

`demo.sh` runs exactly these read-only commands. After `vectros login`:

```bash
./demo.sh
```

## More

```bash
vectros --help                   # all commands
vectros key issue --help         # mint a scoped API key
vectros blueprint list           # browse the bundled blueprints
vectros agents --help            # stored agents: list, get, create, and write a new version
vectros bootstrap --help         # no-code: provision a blueprint + a scoped MCP credential
```

`vectros bootstrap --tenant live --blueprint <name> --client code` provisions a blueprint and
wires the resulting credential into your MCP client in one step. After
`vectros login` it uses that session; with no session, in a terminal, it asks you to paste
a token from the developer portal (https://developer.vectros.ai/settings/cli-token).

Full CLI documentation and the no-code quickstart: **https://docs.vectros.ai**
