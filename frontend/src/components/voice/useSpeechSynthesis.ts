import { useLayoutEffect, useRef, useState } from 'react';
import { vietnameseVoice, watchVoices } from './vietnameseVoice';

const missingVoice = 'Trình duyệt chưa cung cấp giọng tiếng Việt. Hãy chờ vài giây rồi nhấn Nghe câu hỏi. Nếu vẫn thiếu, hãy cài giọng đọc tiếng Việt trong cài đặt giọng nói của hệ điều hành rồi mở lại trình duyệt.';

export function useSpeechSynthesis(disabled: boolean, question: string) {
  const synth = window.speechSynthesis;
  const supported = !!synth && typeof window.SpeechSynthesisUtterance === 'function';
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const [available, setAvailable] = useState<boolean>();

  useLayoutEffect(() => {
    if (supported) return watchVoices(synth, setAvailable);
  }, [supported, synth]);

  useLayoutEffect(() => {
    setSpeaking(false);
    setError('');
    return () => {
      if (!current.current) return;
      current.current = null;
      synth.cancel();
    };
  }, [disabled, question, synth]);

  function toggle() {
    if (!supported || disabled || !question.trim()) return;
    if (current.current) {
      current.current = null;
      synth.cancel();
      setSpeaking(false);
      return;
    }
    setError('');
    const failure = 'Không thể đọc câu hỏi. Hãy kiểm tra giọng đọc trên thiết bị.';
    try {
      // Recheck on click in case the browser changed voices without an event.
      const voice = vietnameseVoice(synth.getVoices());
      setAvailable(!!voice);
      if (!voice) return;
      const utterance = new SpeechSynthesisUtterance(question);
      utterance.lang = 'vi-VN';
      utterance.voice = voice;
      function finish(message: string) {
        if (current.current !== utterance) return;
        current.current = null;
        setSpeaking(false);
        setError(message);
      }
      utterance.onend = () => finish('');
      utterance.onerror = () => finish(failure);
      current.current = utterance;
      setSpeaking(true);
      synth.speak(utterance);
    } catch {
      current.current = null;
      setSpeaking(false);
      setError(failure);
    }
  }

  const unavailable = supported && !disabled && question.trim() && available === false;
  return { supported, speaking, error: unavailable ? missingVoice : error, toggle };
}
