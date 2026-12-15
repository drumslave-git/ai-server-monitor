import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Schemas } from "../api";
import { Button, Status, TestLine } from "../kit";
import { useNewestRead } from "../ui";

type State = Schemas["McpOAuthState"];

/** Sends the browser to the server's login page (an object so that tests can look at where it goes). */
export const leave = { to: (url: string) => window.location.assign(url) };

/** A URL as the browser writes it (the backend writes a saved one the same way), or null if the browser cannot read it
 *  (half typed, or none). */
const href = (url: string) => {
  try {
    return new URL(url.trim()).href;
  } catch {
    return null;
  }
};

/** Whether two URLs are one address as the browser reads them (a host in capitals, no path); one the browser cannot
 *  read is another address. */
const same = (a: string, b: string) => {
  const first = href(a);
  return first !== null && first === href(b);
};

/** The sign-in of an MCP server that uses OAuth (Auth = oauth), for the action row of its Connection group:
 *  `actions` is whether a login is saved and the Connect (or Disconnect) button, `line` the last error (or, while the URL
 *  is not saved, a read that failed; `words` is then why Connect waits for the save, a sentence the caller shows unless Load
 *  tools answered with it).
 *  Connect sends the browser to the server's login; the server sends it back to the app's callback,
 *  which lands on this card again (#/settings/mcp/<name>). A server that does not sign in (name null)
 *  has neither. `url` is the server's URL in the form, `savedUrl` the one saved for this name when the saved
 *  server signs in too (null: not saved yet, or saved with a token). A login and Connect belong to the saved URL:
 *  while the form's URL is another one, the row says so (url not saved) and has no button, until the form is
 *  saved (the state is then read again) or the URL is put back. Until the state of the saved URL is read, the row has
 *  no state, no button and no sentence (which one it is depends on the state). `saved`: the settings as saved (a new
 *  object after every save); every save reads the state again, and so does `reload` (Load tools calls it), so that a
 *  read that failed is not the row's last word. */
export function useMcpSignIn(
  name: string | null,
  url: string,
  savedUrl: string | null,
  saved?: unknown,
): { actions: ReactNode; line: ReactNode; words: string | null; reload: () => void } | null {
  // what was read, with the server and saved URL it was read for: a save that changes the URL leaves the login with the old
  // one, so what was read before it (or answered after it, to an ask made before it) is not shown, and it is read again
  const [read, setRead] = useState<{ key: string; state: State | null } | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const key = `${name}\n${savedUrl}`;
  const known = read?.key === key;
  const state = known ? read.state : null;
  const unsaved = name !== null && savedUrl !== null && !same(url, savedUrl);
  // an error belongs to what the row was about when it came: another server or saved URL, or the URL in the form leaving
  // the saved one or coming back to it, clears it
  const about = unsaved ? "unsaved" : key;
  const [was, setWas] = useState(about);
  if (was !== about) {
    setWas(about);
    setFailed(null);
  }
  // the number of the last read asked for: only its answer counts, so that of two reads that overlap (a save and Load tools,
  // or Connect failing while one is under way) the older one landing last does not take the place of the newer one
  const ask = useNewestRead();

  /** Reads the state again; a good read clears the error an older one left. Whether the answer is the last one asked for. */
  const load = useCallback(async () => {
    if (name === null) return false;
    const asked = `${name}\n${savedUrl}`;
    const isNewest = ask();
    try {
      const all = await api.get<State[]>("/api/mcp/oauth");
      if (!isNewest()) return false;
      setRead({ key: asked, state: all.find((s) => s.name === name) ?? null });
      setFailed(null);
    } catch (e) {
      if (!isNewest()) return false;
      setFailed(`Could not read the sign-in state: ${(e as Error).message}`);
    }
    return true;
  }, [name, savedUrl, ask]);
  useEffect(() => {
    void load();
  }, [load, saved]);
  const reload = useCallback(() => void load(), [load]);

  const connect = async () => {
    if (name === null) return;
    setBusy("connect");
    setFailed(null);
    try {
      const { authorize_url } = await api.post<Schemas["McpOAuthStart"]>(`/api/mcp/oauth/${encodeURIComponent(name)}/connect`, {});
      leave.to(authorize_url);
    } catch (e) {
      // the state is read again first, so that its good read does not clear why Connect failed
      if (await load()) setFailed((e as Error).message);
      setBusy(null);
    }
  };
  const disconnect = async () => {
    if (name === null) return;
    setBusy("disconnect");
    setFailed(null);
    let error: string | null = null;
    try {
      await api.del(`/api/mcp/oauth/${encodeURIComponent(name)}`);
    } catch (e) {
      error = (e as Error).message;
    }
    if ((await load()) && error !== null) setFailed(error);
    setBusy(null);
  };

  if (name === null) return null;
  if (unsaved) {
    // nothing has failed, so they are plain words (no "failed" mark): the row's "url not saved" is the state. The URL is
    // written as the backend writes it, so that the answer of Load tools is the same sentence. A URL the browser cannot
    // read (none, or half typed) gets no words of ours: the backend answers it with its validation error
    const typed = href(url);
    const words =
      !known || typed === null
        ? null
        : state?.connected
          ? `The saved login of ${name} is for ${savedUrl}, not ${typed}: save, then press Connect.`
          : `Connect signs in to ${name} at its saved url ${savedUrl}, not ${typed}: save, then press Connect.`;
    return {
      actions: <Status tone="warn">url not saved</Status>,
      // a read that failed is said beside the sentence (which the caller shows): the sentence comes from an earlier read,
      // which may be out of date
      line: failed && <TestLine ok={false}>{failed}</TestLine>,
      words,
      reload,
    };
  }
  // a saved login the server no longer accepts is one state: expired (not "connected" with an error beside it)
  const expired = state?.connected === true && state.error != null;
  const connected = state?.connected === true && !expired;
  const error = failed ?? state?.error ?? null;
  return {
    actions: known && (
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
    words: null,
    reload,
  };
}
