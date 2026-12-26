import { useCallback, useEffect, useRef, useState } from "react";

interface Recognition {
  lang: string;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
const W = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;

/** Voice ordering with the browser's free Web Speech API. Controls are hidden where unsupported. */
export function useVoice(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [readAloud, setReadAloud] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const cb = useRef(onFinal);
  useEffect(() => {
    cb.current = onFinal;
  });
  const canSpeak = "speechSynthesis" in window;
  const hush = useCallback(() => canSpeak && window.speechSynthesis.cancel(), [canSpeak]);

  function toggle() {
    if (!Ctor) return;
    if (listening) return rec.current?.stop();
    hush();
    const r = new Ctor();
    r.lang = "en-IN";
    r.interimResults = true;
    let final = "";
    r.onresult = (e) => {
      const all = Array.from(e.results);
      final = all.filter((x) => x.isFinal).map((x) => x[0]!.transcript).join(" ");
      setInterim(all.map((x) => x[0]!.transcript).join(" "));
    };
    r.onerror = () => {};
    r.onend = () => {
      setListening(false);
      setInterim("");
      if (final.trim()) cb.current(final);
    };
    rec.current = r;
    r.start();
    setListening(true);
  }
  return {
    canListen: Boolean(Ctor),
    canSpeak,
    listening,
    interim,
    readAloud,
    toggle,
    hush,
    toggleReadAloud: () => {
      if (readAloud) hush();
      setReadAloud(!readAloud);
    },
    speak: (text: string) => {
      if (!readAloud || !canSpeak || !text) return;
      const u = new SpeechSynthesisUtterance(text.replace(/₹\s?/g, "rupees "));
      u.lang = "en-IN";
      window.speechSynthesis.speak(u);
    },
  };
}
