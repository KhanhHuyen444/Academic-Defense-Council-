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
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={handleMockSpeak}
        title={latestAiText ? 'VoiceBar stub - chờ tích hợp Web Speech API' : 'Bật micro'}
        className="px-3 py-2 text-sm border border-border-strong rounded-sm bg-card text-foreground hover:bg-muted disabled:opacity-50"
      >
        Mic (V1 Stub)
      </button>
    </div>
  );
};
