"use client";

import { Mic, MicOff, Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Me } from "@/lib/api";
import { speakable } from "@/lib/speech";
import { keepChoice, readChoice } from "@/lib/storage";
import { Button, Dialog } from "./ui";

type Language = Me["language"];
const LOCALES = { en: "en-IN", kn: "kn-IN", hi: "hi-IN" } as const;

/** The part of the Web Speech API that is used here. TypeScript does not know it. */
type Recognition = EventTarget & {
  lang: string;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type SpeechWindow = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const recogniser = () => (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;

const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it in your browser's settings for this site.",
  "service-not-allowed": "Your browser does not allow dictation here.",
  "audio-capture": "No microphone was found.",
  network: "Your browser's dictation service could not be reached.",
  "language-not-supported": "Your browser cannot write down this language.",
  "no-speech": "Nothing was heard. Try again.",
};
const AGREED = "marginowl:dictation";
const never = () => () => {};

/** Writes down what the student says. Some browsers send the sound to their maker, so it asks before the first time. */
export function Dictate({ language, onText }: { language: Language; onText: (said: string) => void }) {
  const supported = useSyncExternalStore(never, () => !!recogniser(), () => false);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState("");
  const running = useRef<Recognition | null>(null);
  const write = useRef(onText);
  useEffect(() => {
    write.current = onText;
  }, [onText]);
  useEffect(() => () => running.current?.abort(), []);
  if (!supported) return null;

  const listen = () => {
    setProblem("");
    const speech = new (recogniser()!)();
    speech.lang = LOCALES[language];
    speech.continuous = true;
    speech.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        if (result.isFinal) write.current(result[0]!.transcript.trim());
      }
    };
    speech.onerror = (e) => e.error !== "aborted" && setProblem(ERRORS[e.error] ?? "Dictation stopped. Try again.");
    speech.onend = () => {
      running.current = null;
      setListening(false);
    };
    running.current = speech;
    speech.start();
    setListening(true);
  };
  const press = () => {
    if (listening) running.current?.stop();
    else if (readChoice(AGREED)) listen();
    else setAsking(true);
  };
  return (
    <>
      <Button className="aria-pressed:border-error aria-pressed:bg-error/10" aria-label={listening ? "Stop dictation" : "Dictate"} title={listening ? "Stop dictation" : "Dictate"} aria-pressed={listening} onClick={press}>
        {listening ? <MicOff aria-hidden className="size-5 text-error" /> : <Mic aria-hidden className="size-5" />}
      </Button>
      <span role="status" className={problem ? "text-sm" : "sr-only"}>
        {problem || (listening ? "Listening" : "")}
      </span>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Use dictation?"
        description="Your browser turns speech into text. Many browsers, such as Chrome and Edge, send the sound to their maker to do that. MarginOwl only gets the text, and you can change it before you send it."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setAsking(false)}>Not now</Button>
          <Button
            variant="primary"
            onClick={() => {
              keepChoice(AGREED, "1");
              setAsking(false);
              listen();
            }}
          >
            Use dictation
          </Button>
        </div>
      </Dialog>
    </>
  );
}

// Other voices would send the text to their maker.
const localVoice = (language: Language) =>
  "speechSynthesis" in window
    ? window.speechSynthesis.getVoices().find((v) => v.localService && v.lang.toLowerCase().startsWith(language))
    : undefined;

const onVoices = (changed: () => void) => {
  if (!("speechSynthesis" in window)) return () => {};
  window.speechSynthesis.addEventListener("voiceschanged", changed);
  return () => window.speechSynthesis.removeEventListener("voiceschanged", changed);
};

/** Reads a text aloud with a voice on this device. Shows nothing when there is none for the language. */
export function ReadAloud({ text, language }: { text: string; language: Language }) {
  const hasVoice = useSyncExternalStore(onVoices, () => !!localVoice(language), () => false);
  const [reading, setReading] = useState(false);
  const started = useRef(false);
  const session = useRef(0);
  useEffect(
    () => () => {
      session.current++;
      if (started.current) window.speechSynthesis.cancel();
    },
    [],
  );
  if (!hasVoice) return null;
  const stop = () => {
    session.current++;
    started.current = false;
    setReading(false);
    window.speechSynthesis.cancel();
  };
  const read = () => {
    const id = ++session.current;
    started.current = false;
    window.speechSynthesis.cancel(); // another answer may still be read
    const parts = speakable(text);
    const voice = localVoice(language);
    if (!parts.length || !voice) {
      setReading(false);
      return;
    }
    started.current = true;
    setReading(true);
    parts.forEach((part, i) => {
      const speech = new SpeechSynthesisUtterance(part);
      speech.voice = voice;
      speech.lang = voice.lang;
      if (i === parts.length - 1) {
        speech.onend = () => {
          if (session.current !== id) return;
          stop();
        };
      }
      speech.onerror = () => {
        if (session.current !== id) return;
        stop();
      };
      window.speechSynthesis.speak(speech);
    });
  };
  return (
    <Button aria-pressed={reading} className="px-3 aria-pressed:border-primary aria-pressed:bg-primary-soft" onClick={reading ? stop : read}>
      {reading ? <Square aria-hidden className="size-4" /> : <Volume2 aria-hidden className="size-4" />}
      {reading ? "Stop reading" : "Read aloud"}
    </Button>
  );
}
