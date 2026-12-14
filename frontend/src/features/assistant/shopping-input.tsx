'use client';
import { useEffect, useRef, useState } from 'react';
import { api, messageOf } from '@/lib/api';

const amounts: Record<string, number> = {
  một: 1,
  hai: 2,
  ba: 3,
  bốn: 4,
  năm: 5,
  sáu: 6,
  bảy: 7,
  tám: 8,
  chín: 9,
  mười: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const itemStart =
  '(\\d+|' +
  Object.keys(amounts).join('|') +
  ')\\s+(hộp|gói|chai|túi|quả|cái|lon|lốc|thùng|kg|bottle(?:s)?(?: of)?|box(?:es)?(?: of)?|packs?(?: of)?)(?=\\s)';
function voiceDraft(transcript: string) {
  if (!new RegExp('^' + itemStart, 'iu').test(transcript)) return transcript;
  const list = transcript.replace(
    new RegExp('(^|[,;]\\s*|\\s+(?:và |and )?)' + itemStart, 'giu'),
    (_text, separator, count, unit) =>
      (separator ? ', ' : '') + (amounts[count.toLowerCase()] ?? count) + ' ' + unit,
  );
  return 'Mua ' + list;
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  abort(): void;
  stop(): void;
}
const examples = [
  ['Tồn kho gần tôi', 'Cửa hàng nào gần tôi còn trứng gà?'],
  ['Thay món', 'Hết sữa A, có loại nào tương tự?'],
  ['Mua lại', 'Đặt lại đơn tuần trước'],
  ['Công thức', 'Nấu canh chua dưới 150k'],
  ['Chế độ ăn', 'Tìm món không gluten'],
  ['So sánh', 'So sánh sữa A với sữa B'],
  ['Giờ nhận', 'Khung giờ nào ít khách?'],
  ['Mã giảm giá', 'So sánh mã giảm giá'],
  ['Mua kèm', 'Gợi ý mua kèm'],
  ['Nhắc mua', 'Nhắc mua gạo mỗi 14 ngày'],
  ['Lịch đã lưu', 'Xem lịch nhắc'],
  ['Hỗ trợ đơn', 'Tôi muốn gửi yêu cầu đổi trả'],
] as const;
export function ShoppingInput({
  token,
  disabled,
  onDraft,
}: {
  token: string | null;
  disabled: boolean;
  onDraft: (text: string) => void;
}) {
  const [show, setShow] = useState(false),
    [file, setFile] = useState<File | null>(null),
    [lang, setLang] = useState('vi-VN');
  const [listening, setListening] = useState(false),
    [reading, setReading] = useState(false),
    [note, setNote] = useState('');
  const rec = useRef<Recognition | null>(null),
    active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (rec.current) {
        rec.current.onresult = null;
        rec.current.onerror = null;
        rec.current.onend = null;
        rec.current.abort();
      }
      active.current?.abort();
    },
    [],
  );
  function voice() {
    if (rec.current) {
      rec.current.stop();
      return;
    }
    const browser = window as typeof window & {
      SpeechRecognition?: new () => Recognition;
      webkitSpeechRecognition?: new () => Recognition;
    };
    const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Engine) {
      setNote(
        'Trình duyệt này chưa hỗ trợ nhận giọng nói. Bạn có thể dùng micro của bàn phím để nhập.',
      );
      return;
    }
    const device = new Engine();
    rec.current = device;
    device.lang = lang;
    device.interimResults = false;
    device.onresult = (e) => {
      const draft = Array.from(e.results, (r) => r[0].transcript)
        .join(' ')
        .trim();
      if (draft) {
        onDraft(voiceDraft(draft));
        setNote('Đã nhận giọng nói. Bạn xem lại rồi bấm gửi.');
      }
    };
    device.onerror = (e) =>
      setNote(
        e.error === 'not-allowed'
          ? 'Chưa được cấp quyền micro. Bạn có thể tiếp tục nhập bằng bàn phím.'
          : 'Chưa nhận được giọng nói. Bạn thử lại nhé.',
      );
    device.onend = () => {
      rec.current = null;
      setListening(false);
    };
    try {
      device.start();
      setListening(true);
      setNote('Đang nghe…');
    } catch {
      rec.current = null;
      setNote('Chưa mở được micro.');
    }
  }
  async function read() {
    if (!file || active.current) return;
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 4 * 1024 * 1024) {
      setNote('Chọn ảnh JPEG hoặc PNG tối đa 4 MB.');
      return;
    }
    const ctl = new AbortController();
    active.current = ctl;
    setReading(true);
    setNote('');
    try {
      const data = new FormData();
      data.set('image', file);
      const res = await api<{ draft: string }>('/assistant/image-draft', {
        method: 'POST',
        body: data,
        token,
        signal: ctl.signal,
        timeoutMs: 35000,
      });
      if (!ctl.signal.aborted) {
        onDraft(res.draft);
        setNote('Đã điền bản nháp. Bạn kiểm tra tên và số lượng trước khi gửi.');
      }
    } catch (e) {
      if (!ctl.signal.aborted) setNote(messageOf(e));
    } finally {
      if (!ctl.signal.aborted) {
        active.current = null;
        setReading(false);
      }
    }
  }
  return (
    <div className="mam-more">
      <button
        type="button"
        aria-expanded={show}
        onClick={() => {
          setShow(!show);
          if (show) {
            rec.current?.abort();
          }
        }}
      >
        Tiện ích mua sắm · Giọng nói và ảnh
      </button>
      {show && (
        <div className="mam-extra">
          <div className="mam-examples">
            {examples.map(([title, prompt]) => (
              <button
                key={title}
                disabled={disabled || reading || listening}
                type="button"
                onClick={() => {
                  onDraft(prompt);
                  setShow(false);
                }}
              >
                {title}
              </button>
            ))}
          </div>
          <div>
            <label>
              Ngôn ngữ đọc{' '}
              <select value={lang} disabled={listening} onChange={(e) => setLang(e.target.value)}>
                <option value="vi-VN">Tiếng Việt</option>
                <option value="en-US">English</option>
              </select>
            </label>{' '}
            <button type="button" disabled={disabled || reading} onClick={voice}>
              {listening ? 'Dừng ghi' : 'Đọc bằng micro'}
            </button>
          </div>
          <label>
            Ảnh sản phẩm hoặc danh sách
            <input
              type="file"
              disabled={disabled || reading || listening}
              accept="image/png,image/jpeg"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setNote('');
              }}
            />
          </label>
          {file && (
            <button
              type="button"
              disabled={disabled || reading || listening}
              onClick={() => void read()}
            >
              {reading ? 'Đang đọc ảnh…' : 'Gửi ảnh cho Gemini để đọc'}
            </button>
          )}
          {note && <small role="status">{note}</small>}
        </div>
      )}
    </div>
  );
}
