# Outside agents

To let another app control T3 Code, run **Use T3 Code in another app (MCP)** from the command palette. For the reverse direction see [MCP servers and skills](./tools.md).

**Access covers the environment.** A project ID selects a target without restricting access to it. Don't authorize a client that should only see one project.

Enable [T3 Connect](./remote-access.md) for cloud assistants. Copy **MCP URL** in **Settings → Sharing & access** or run `t3 mcp url` on the host. OAuth needs HTTPS or localhost.

## CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your T3 Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Sharing & access** / `t3 auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.
- For an agent that signs in through a `localhost` address, the page offers **Continue on this computer** after approval. If the agent runs on another machine, choose **Copy link** and give the link to the agent there; the link works once, within a minute.
- For longer sign-ins, or several with one code, create the code with `t3 auth pairing create --session-ttl 180d`, `--reusable`, or both. Give a reusable code its own `--ttl` (such as `--ttl 7d`). Either option makes a code that only approves agent sign-ins and cannot pair a device; `t3 auth pairing revoke` cancels it early.

## Agents on your tailnet

- **Bots on tagged machines** can sign in without anyone approving them. Start the host with the tags to trust and the most each may do, for example `T3CODE_TAILSCALE_MCP_TAGS="tag:bot=auto-accept-edits" t3 serve --host <tailnet-ip>`. List several as `tag:a=read-only,tag:b=full-access`; the levels are `read-only`, `approval-required`, `auto-accept-edits`, `auto` and `full-access`, and a machine with several listed tags gets the lowest. The agent still signs in over an `https` address such as [Tailscale HTTPS](./remote-access.md#tailscale-https), and only a sign-in that returns to `localhost` is approved this way; other sign-ins and other tags use the approval page. Revoking such an agent sends its machine's next sign-in to the approval page until you run `t3 auth tailscale unblock` on the host.
- **Your own machines** can use each other's tools with no sign-in. Start each host with `T3CODE_TAILSCALE_MCP_OWNER_ACCESS=full-access t3 serve --host <tailnet-ip>` (or a lower level), then give agents the plain address `http://<tailnet-ip>:3773/mcp` with no authentication. Only untagged machines you own get in. Each shows up in **Settings → Sharing & access** as `<machine> (Tailscale)`; revoking it blocks that machine until `t3 auth tailscale unblock`.
- Agents inside T3 Code need no setup: `t3_machine_call` runs any T3 tool on another of your computers through its own host, with every provider, and answers at once with when a sleeping computer was last seen. Only full-access threads and clients can use it. `t3_environment_read` lists your other computers, whether each is online, and the threads and watched pull requests on its own host.

Call `t3_thread_launch` with a `title`, a `message` and either `projectId` or `scratch: true`. Include a unique `clientRequestId` for recovery. Follow up with `t3_thread_wait` or `t3_thread_read`. Outside agents can't be woken automatically.

If a launch reply is lost, call `t3_thread_list` in the same session and environment before retrying. Pass the original `clientRequestId` and `projectId`. For Scratch, replace `projectId` with `allProjects: true`.

## Host scripts (`t3 thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(t3 thread start . "Find why the tests are slow")
t3 thread send "$id" "Now fix it" --wait
t3 thread send "$id" "Start over: review the diff" --fresh
t3 thread show "$id"
t3 thread configure "$id" --provider codex --model gpt-5.5
t3 thread settle "$id"
t3 thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `configure` changes the next turn's model. Wait for idle before switching providers.
- `send` answers a pending question. Use `--fresh` for a new session after answering. Literal `/clear` here sends text.
- Use `t3 thread unsettle` or send a message to reopen.
