import { useLayoutEffect, useRef, useState } from 'react';
import { recognitionConstructor, recognitionError, sessionResults, type Recognition } from './recognition';

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';

export function useSpeechRecognition(disabled: boolean, question: string, onText: (text: string) => void) {
  const Constructor = recognitionConstructor();
  const current = useRef<Recognition | null>(null);
  const callback = useRef(onText);
  const [phase, setPhase] = useState<Phase>('idle');
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');

  useLayoutEffect(() => { callback.current = onText; }, [onText]);
  useLayoutEffect(() => {
    setPhase('idle');
    setPreview('');
    setError('');
    return () => {
      const previous = current.current;
      current.current = null;
      previous?.abort();
    };
  }, [disabled, question]);

  function toggle() {
    if (disabled || !Constructor) return;
    try {
      if (current.current) {
        setPhase('stopping');
        current.current.stop(); // Allow a last final result before onend.
        return;
      }
      const mic = new Constructor();
      const read = sessionResults();
      let received = false;
      current.current = mic;
      setError('');
      setPhase('starting');
      mic.lang = 'vi-VN';
      mic.continuous = true;
      mic.interimResults = true;
      mic.onstart = () => {
        if (current.current === mic) setPhase(old => old === 'starting' ? 'listening' : old);
      };
      mic.onresult = ({ results }) => {
        if (current.current !== mic) return;
        const { text, preview } = read(results);
        setPreview(preview);
        if (text) {
          received = true;
          callback.current(text);
        }
      };
      mic.onerror = ({ error }) => {
        if (current.current !== mic) return;
        setPhase('stopping');
        setPreview('');
        setError(recognitionError(error));
      };
      mic.onend = () => {
        if (current.current !== mic) return;
        current.current = null;
        setPhase('idle');
        setPreview('');
        if (!received) setError(old => old || recognitionError('no-speech'));
      };
      mic.start();
    } catch (cause) {
      const mic = current.current;
      current.current = null;
      mic?.abort();
      setPhase('idle');
      setPreview('');
      setError(recognitionError(cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? 'not-allowed' : 'unknown'));
    }
  }

  return { supported: !!Constructor, phase, preview, error, toggle };
}
