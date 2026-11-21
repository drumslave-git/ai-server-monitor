import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Schemas } from "../api";
import { Button, Status, TestLine } from "../kit";

type State = Schemas["McpOAuthState"];

/** Sends the browser to the server's login page (an object so that tests can look at where it goes). */
export const leave = { to: (url: string) => window.location.assign(url) };

/** The sign-in of an MCP server that uses OAuth (Auth = oauth), for the action row of its Connection group:
 *  `actions` is whether a login is saved and the Connect (or Disconnect) button, `line` the last error.
 *  Connect sends the browser to the server's login; the server sends it back to the app's callback,
 *  which lands on this card again (#/settings/mcp/<name>). A server that does not sign in (name null)
 *  has neither. */
export function useMcpSignIn(name: string | null): { actions: ReactNode; line: ReactNode } | null {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (name === null) return;
    try {
      const all = await api.get<State[]>("/api/mcp/oauth");
      setState(all.find((s) => s.name === name) ?? null);
    } catch (e) {
      setFailed(`Could not read the sign-in state: ${(e as Error).message}`);
    }
  }, [name]);
  useEffect(() => {
    void load();
  }, [load]);

  const connect = async () => {
    if (name === null) return;
    setBusy("connect");
    setFailed(null);
    try {
      const { authorize_url } = await api.post<Schemas["McpOAuthStart"]>(`/api/mcp/oauth/${encodeURIComponent(name)}/connect`, {});
      leave.to(authorize_url);
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(null);
      void load();
    }
  };
  const disconnect = async () => {
    if (name === null) return;
    setBusy("disconnect");
    setFailed(null);
    try {
      await api.del(`/api/mcp/oauth/${encodeURIComponent(name)}`);
    } catch (e) {
      setFailed((e as Error).message);
    }
    setBusy(null);
    await load();
  };

  if (name === null) return null;
  // a saved login the server no longer accepts is one state: expired (not "connected" with an error beside it)
  const expired = state?.connected === true && state.error != null;
  const connected = state?.connected === true && !expired;
  const error = failed ?? state?.error ?? null;
  return {
    actions: (
      <>
        <Status tone={expired ? "crit" : connected ? "ok" : "off"}>{expired ? "sign-in expired" : connected ? "connected" : "not connected"}</Status>
        {!connected && (
          <Button disabled={busy !== null} onClick={() => void connect()}>
            {busy === "connect" ? "connecting…" : expired ? "connect again" : "connect"}
          </Button>
        )}
        {connected && (
          <Button disabled={busy !== null} onClick={() => void disconnect()}>
            {busy === "disconnect" ? "disconnecting…" : "disconnect"}
          </Button>
        )}
      </>
    ),
    line: error && <TestLine ok={false}>{error}</TestLine>,
  };
}
