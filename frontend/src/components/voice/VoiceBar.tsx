import { Mic } from 'lucide-react';
import React from 'react';

export interface VoiceBarProps {
  disabled?: boolean;
  latestAiText?: string;
  onTranscriptReady: (text: string) => void;
}

/**
 * Stub component Ngày 1 (Quyên nhúng sẵn vào DefensePage).
 * Ngọc Tuyền triển khai Web Speech API (STT/TTS mức V1 -> V2) ngay trong file này.
 */
export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText,
  onTranscriptReady,
}) => {
  const handleMockSpeak = () => {
    onTranscriptReady('[Voice Mock] Em xin trình bày về mục tiêu và phương pháp của đề tài.');
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={handleMockSpeak}
      aria-label="Mic mô phỏng"
      title={latestAiText ? 'Mic mô phỏng · Thêm lời nói mẫu vào bản nháp' : 'Mic mô phỏng'}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-burgundy transition-colors enabled:hover:bg-muted enabled:hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Mic aria-hidden="true" size={20} strokeWidth={1.8} />
    </button>
  );
};
