// Chỉ khai báo phần Web Speech API chưa có trong lib.dom của dự án.
export interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: () => void;
  onresult: (event: { results: ArrayLike<SpeechRecognitionResult> }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}

type Constructor = new () => Recognition;

export function recognitionConstructor() {
  const browser = window as Window & {
    SpeechRecognition?: Constructor;
    webkitSpeechRecognition?: Constructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

// Each event contains the whole session. Final entries keep their index.
export function sessionResults() {
  let nextFinal = 0;
  return (results: ArrayLike<SpeechRecognitionResult>) => {
    const final: string[] = [];
    const interim: string[] = [];
    for (let i = nextFinal; i < results.length; i++) {
      const result = results[i];
      const text = result[0]?.transcript.trim();
      if (result.isFinal) nextFinal = i + 1;
      if (text) (result.isFinal ? final : interim).push(text);
    }
    return { text: final.join(' '), preview: interim.join(' ') };
  };
}

export function recognitionError(code: string) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Không có quyền nhận dạng giọng nói. Hãy kiểm tra quyền micro của trang.';
    case 'audio-capture':
      return 'Không truy cập được micro. Hãy kiểm tra thiết bị đầu vào.';
    case 'no-speech':
      return 'Chưa nghe rõ lời nói. Hãy bật micro và thử lại.';
    case 'network':
      return 'Lỗi mạng khi nhận dạng. Hãy kiểm tra kết nối và thử lại.';
    case 'language-not-supported':
      return 'Trình duyệt chưa hỗ trợ nhận dạng tiếng Việt.';
    default:
      return 'Không thể nhận dạng giọng nói. Bạn có thể nhập bằng bàn phím.';
  }
}
