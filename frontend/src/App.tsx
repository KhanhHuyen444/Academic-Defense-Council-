import { useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import {
  BookOpen,
  ClipboardCheck,
  GraduationCap,
  MessageSquare,
  Mic,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { VoiceBar } from '@/components/voice/VoiceBar';

interface RouteFrameProps {
  title: string;
  description: string;
  routePath: string;
}

function RouteFrame({ title, description, routePath }: RouteFrameProps) {
  return (
    <Card className="bg-white border border-slate-200 rounded-lg shadow-none">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl text-slate-900">{title}</CardTitle>
          <Badge variant="outline">{routePath}</Badge>
        </div>
        <CardDescription className="text-slate-600">{description}</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-slate-500">
        Khung giao diện đã sẵn sàng cho giai đoạn tích hợp tiếp theo.
      </CardContent>
    </Card>
  );
}

function VoiceTestFrame() {
  const [transcript, setTranscript] = useState<string>('');

  return (
    <Card className="bg-white border border-slate-200 rounded-lg shadow-none">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl text-slate-900">
            Kiểm thử VoiceBar (Web Speech API)
          </CardTitle>
          <Badge variant="outline">/voice-test</Badge>
        </div>
        <CardDescription className="text-slate-600">
          Khu vực kiểm thử độc lập module thu âm và đọc câu hỏi phản biện.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <VoiceBar
          latestAiText="Mục tiêu nghiên cứu cốt lõi của đề tài là gì?"
          onTranscriptReady={(text) => setTranscript(text)}
        />
        {transcript ? (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
            {transcript}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const NAV_ITEMS = [
  { to: '/', label: 'Trang chủ', icon: BookOpen },
  { to: '/defense', label: 'Phản biện', icon: MessageSquare },
  { to: '/result', label: 'Kết quả', icon: ClipboardCheck },
  { to: '/lecturer', label: 'Giảng viên HITL', icon: GraduationCap },
  { to: '/voice-test', label: 'Voice Test', icon: Mic },
];

function AppShell() {
  const location = useLocation();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <GraduationCap className="h-5 w-5" />
            <span>Hội đồng Phản biện Học thuật Ảo</span>
          </div>
          <nav className="flex items-center gap-2">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
              const active = location.pathname === to;
              return (
                <Link
                  key={to}
                  to={to}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm transition-colors ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8">
        <Routes>
          <Route
            path="/"
            element={
              <RouteFrame
                routePath="/"
                title="Cổng nộp Khóa luận & Khởi tạo Phiên"
                description="Tải tệp PDF khóa luận và chọn điều kiện thực nghiệm để bắt đầu phiên phản biện."
              />
            }
          />
          <Route
            path="/defense"
            element={
              <RouteFrame
                routePath="/defense"
                title="Phòng Phản biện Đa tác tử"
                description="Hội đồng gồm Research Agent, Method Agent và Critical Reviewer đặt câu hỏi thích ứng."
              />
            }
          />
          <Route
            path="/result"
            element={
              <RouteFrame
                routePath="/result"
                title="Kết quả Đánh giá Rubric 3"
                description="Tổng hợp điểm 5 tiêu chí (D1–D5), bằng chứng lượt hỏi và nhận xét chi tiết."
              />
            }
          />
          <Route
            path="/lecturer"
            element={
              <RouteFrame
                routePath="/lecturer"
                title="Bảng Đánh giá Giảng viên (HITL)"
                description="Chấm điểm độc lập trước khi mở đối chiếu AI_PRE_HITL và phê duyệt kết quả cuối."
              />
            }
          />
          <Route path="/voice-test" element={<VoiceTestFrame />} />
        </Routes>
      </main>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  );
}

export default App;
