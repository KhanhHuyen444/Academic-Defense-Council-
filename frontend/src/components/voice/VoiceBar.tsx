import React from 'react';
import { Mic, Square, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSpeechRecognition } from './useSpeechRecognition';
import { useSpeechSynthesis } from './useSpeechSynthesis';

export interface VoiceBarProps {
  disabled?: boolean;
  latestAiText?: string;
  onTranscriptReady: (text: string) => void;
}

export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText = '',
  onTranscriptReady,
}) => {
  const mic = useSpeechRecognition(disabled, latestAiText, onTranscriptReady);
  const reader = useSpeechSynthesis(disabled, latestAiText);
  const active = mic.phase !== 'idle';
  const status = {
    idle: reader.speaking ? 'Đang đọc câu hỏi…' : '',
    starting: 'Đang bật micro…',
    listening: mic.preview ? 'Đang nhận dạng…' : 'Đang nghe…',
    stopping: 'Đang hoàn tất nhận dạng…',
  }[mic.phase];

  return (
    <div role="group" aria-label="Điều khiển giọng nói" className="space-y-2 text-sm text-slate-600">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={mic.toggle}
          disabled={disabled || !mic.supported || reader.speaking || mic.phase === 'stopping'}
          className="bg-slate-900 text-white hover:bg-slate-800">
          {active ? <Square aria-hidden /> : <Mic aria-hidden />}
          {active ? 'Dừng micro' : 'Bật micro'}
        </Button>
        <Button type="button" variant="outline" onClick={reader.toggle}
          disabled={disabled || !reader.supported || active || !latestAiText.trim()}>
          {reader.speaking ? <Square aria-hidden /> : <Volume2 aria-hidden />}
          {reader.speaking ? 'Dừng đọc' : 'Nghe câu hỏi'}
        </Button>
        <span role="status">{status}</span>
      </div>
      {mic.preview && <p className="break-words italic">Tạm nhận dạng được “{mic.preview}”</p>}
      {!mic.supported && <p>Trình duyệt chưa hỗ trợ nhận dạng giọng nói. Bạn có thể nhập bằng bàn phím.</p>}
      {!reader.supported && <p>Trình duyệt chưa hỗ trợ đọc câu hỏi.</p>}
      {(mic.error || reader.error) && (
        <p role="alert" className="text-red-700">{[mic.error, reader.error].filter(Boolean).join(' ')}</p>
      )}
    </div>
  );
};
