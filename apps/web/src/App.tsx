import type { Profile } from "@twiggy/shared";
import { useEffect, useState } from "react";
import { api, ApiError, getToken, setToken } from "./api";
import { Welcome } from "./Welcome";
import { Workspace } from "./Workspace";

export function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "offline">(getToken() ? "loading" : "ready");

  useEffect(() => {
    void api.wake(); // free hosting sleeps: start waking it before the first click
    if (getToken()) void restore();
  }, []);

  async function restore() {
    setState("loading");
    try {
      setProfile((await api.me()).profile);
      setState("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setToken(null);
        setState("ready");
      } else setState("offline");
    }
  }
  const enter = (a: { token: string; profile: Profile }) => {
    setToken(a.token);
    setProfile(a.profile);
  };
  const leave = () => {
    void api.logout().finally(() => setToken(null));
    sessionStorage.removeItem("twiggy.chat");
    setProfile(null);
  };

  if (state !== "ready")
    return (
      <main className="on-field grid h-full place-items-center p-6 text-center">
        <div role="status">
          <p className="font-display text-2xl font-semibold">{state === "loading" ? "Opening your kitchen…" : "Twiggy isn't answering yet"}</p>
          {state === "offline" && (
            <>
              <p className="mt-2 text-moss">The server may be waking up. This can take up to a minute.</p>
              <button className="btn-dark mt-5" onClick={() => void restore()}>Try again</button>
            </>
          )}
        </div>
      </main>
    );
  return profile ? <Workspace profile={profile} onProfile={setProfile} onLeave={leave} /> : <Welcome onEnter={enter} />;
}
