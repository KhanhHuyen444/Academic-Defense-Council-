export function vietnameseVoice(voices: readonly SpeechSynthesisVoice[]) {
  return voices.find(v => /^vi[-_]vn$/i.test(v.lang.trim()))
    ?? voices.find(v => /^vi(?:[-_]|$)/i.test(v.lang.trim()));
}

export function watchVoices(synth: SpeechSynthesis, update: (available: boolean) => void) {
  function refresh() {
    update(!!vietnameseVoice(synth.getVoices()));
  }
  // Subscribe before requesting the initial, possibly empty, voice list.
  synth.addEventListener('voiceschanged', refresh);
  refresh();
  return () => synth.removeEventListener('voiceschanged', refresh);
}
