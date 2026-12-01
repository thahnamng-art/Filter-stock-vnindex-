import React, { useState } from 'react';
import { X, Bookmark, Save, Trash2, Download, Upload, Check } from 'lucide-react';
import { ScreenerPreset, AnyFilterRule } from '../types/screener';

interface PresetManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentRules: AnyFilterRule[];
  presets: ScreenerPreset[];
  activePresetId: string | null;
  onApplyPreset: (preset: ScreenerPreset) => void;
  onSavePreset: (name: string, description: string) => void;
  onDeletePreset: (id: string) => void;
  onImportJson: (rules: AnyFilterRule[]) => void;
}

export const PresetManagerModal: React.FC<PresetManagerModalProps> = ({
  isOpen,
  onClose,
  currentRules,
  presets,
  activePresetId,
  onApplyPreset,
  onSavePreset,
  onDeletePreset,
  onImportJson
}) => {
  const [tab, setTab] = useState<'LOAD' | 'SAVE' | 'JSON'>('LOAD');
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetDesc, setNewPresetDesc] = useState('');
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPresetName.trim()) return;
    onSavePreset(newPresetName.trim(), newPresetDesc.trim() || 'Bộ lọc tùy chỉnh');
    setNewPresetName('');
    setNewPresetDesc('');
    setTab('LOAD');
  };

  const handleExportJson = () => {
    const exported = JSON.stringify(currentRules, null, 2);
    setJsonText(exported);
    setJsonError(null);
    navigator.clipboard.writeText(exported);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleImportJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      if (Array.isArray(parsed)) {
        setJsonError(null);
        onImportJson(parsed);
        onClose();
      } else {
        setJsonError('JSON không hợp lệ: Phải là mảng danh sách các quy tắc lọc.');
      }
    } catch (err: any) {
      setJsonError('Lỗi định dạng JSON: ' + err.message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-200">
      <div className="w-full sm:max-w-lg bg-[#111723] border border-[#232d3f] rounded-t-3xl sm:rounded-2xl max-h-[88vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Grab Handle */}
        <div className="w-10 h-1.5 bg-slate-700 rounded-full mx-auto my-2.5 sm:hidden shrink-0" />

        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[#1e2738] shrink-0">
          <div className="flex items-center gap-2">
            <Bookmark className="w-4 h-4 text-purple-400" />
            <h3 className="text-sm font-bold text-slate-100">Quản lý Bộ lọc mẫu</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ quản lý bộ lọc"
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-[#1a2232]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Control Tabs */}
        <div className="flex border-b border-[#1e2738] bg-[#0c1018] px-4 pt-1 shrink-0">
          <button
            type="button"
            onClick={() => setTab('LOAD')}
            className={`flex-1 min-h-[44px] text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              tab === 'LOAD' ? 'border-purple-500 text-purple-300' : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Bộ lọc mẫu ({presets.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('SAVE')}
            className={`flex-1 min-h-[44px] text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              tab === 'SAVE' ? 'border-purple-500 text-purple-300' : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Lưu hiện tại
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('JSON');
              setJsonError(null);
              setJsonText(JSON.stringify(currentRules, null, 2));
            }}
            className={`flex-1 min-h-[44px] text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              tab === 'JSON' ? 'border-purple-500 text-purple-300' : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            JSON
          </button>
        </div>

        {/* Tab 1: LOAD PRESETS */}
        {tab === 'LOAD' && (
          <div className="p-4 overflow-y-auto space-y-2.5">
            {presets.map((p) => {
              const isActive = p.id === activePresetId;
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    onApplyPreset(p);
                    onClose();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onApplyPreset(p);
                      onClose();
                    }
                  }}
                  className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer active:scale-[0.99] ${
                    isActive
                      ? 'bg-purple-950/25 border-purple-500/70'
                      : 'bg-[#151c29] border-[#222e40] hover:border-slate-600'
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <h4 className="text-[13px] font-bold text-slate-100 truncate">{p.name}</h4>
                    <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">
                      {p.description}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                      {p.isCustom ? 'Tự tạo' : 'Chuẩn hệ thống'} · {p.rules.length} tiêu chí
                    </p>
                  </div>

                  <div
                    className="flex items-center gap-1.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onApplyPreset(p);
                        onClose();
                      }}
                      className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-purple-600 text-white'
                          : 'bg-[#1d2638] text-purple-300 hover:bg-purple-600 hover:text-white'
                      }`}
                    >
                      {isActive ? 'Đang dùng' : 'Áp dụng'}
                    </button>
                    {p.isCustom && (
                      <button
                        type="button"
                        aria-label={`Xóa bộ lọc ${p.name}`}
                        onClick={() => onDeletePreset(p.id)}
                        className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-500 hover:text-rose-400 hover:bg-[#1f283d]"
                        title="Xóa bộ lọc tùy chỉnh này"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab 2: SAVE CURRENT PRESET */}
        {tab === 'SAVE' && (
          <form onSubmit={handleSave} className="p-5 space-y-4 text-xs">
            <div>
              <label className="font-semibold text-slate-200 block mb-1.5">
                Tên bộ lọc
              </label>
              <input
                type="text"
                placeholder="Ví dụ: Lọc Pocket Pivot & Banker tăng mạnh"
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                required
                className="w-full min-h-[44px] bg-[#172030] border border-[#252f42] rounded-xl px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-purple-500"
              />
            </div>
            <div>
              <label className="font-semibold text-slate-200 block mb-1.5">
                Mô tả chiến lược (tùy chọn)
              </label>
              <textarea
                placeholder="Ghi chú về mục đích, chiến lược trading của bộ lọc..."
                rows={3}
                value={newPresetDesc}
                onChange={(e) => setNewPresetDesc(e.target.value)}
                className="w-full bg-[#172030] border border-[#252f42] rounded-xl px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-purple-500"
              />
            </div>

            <div className="p-3.5 rounded-xl bg-[#141b27] border border-[#1f2a3c]">
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Bộ lọc này sẽ lưu trạng thái hiện tại gồm <strong className="text-slate-200">{currentRules.length} tiêu chí</strong> (bao gồm cả các thông số tùy biến chu kỳ, min/max, và trạng thái bật/tắt).
              </p>
            </div>

            <button
              type="submit"
              className="w-full min-h-[48px] rounded-xl bg-purple-600 hover:bg-purple-500 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-purple-900/30 transition-all"
            >
              <Save className="w-4 h-4" />
              Lưu vào Bộ lọc của tôi
            </button>
          </form>
        )}

        {/* Tab 3: JSON RAW IMPORT / EXPORT */}
        {tab === 'JSON' && (
          <div className="p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Cấu hình JSON bộ lọc:</span>
              <button
                type="button"
                onClick={handleExportJson}
                className="min-h-[40px] px-3 rounded-lg flex items-center gap-1.5 text-purple-400 hover:text-purple-300 hover:bg-[#192233] font-semibold"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Download className="w-3.5 h-3.5" />}
                {copied ? 'Đã sao chép!' : 'Copy JSON'}
              </button>
            </div>

            {jsonError && (
              <div className="px-3 py-2 rounded-xl bg-rose-950/50 border border-rose-800/60 text-rose-300 text-[11px]">
                {jsonError}
              </div>
            )}

            <textarea
              rows={8}
              value={jsonText}
              onChange={(e) => {
                setJsonText(e.target.value);
                if (jsonError) setJsonError(null);
              }}
              className="w-full bg-[#0a0e16] border border-[#222e40] rounded-xl p-3 font-mono text-[11px] text-slate-200 focus:outline-none focus:border-purple-500"
            />

            <button
              type="button"
              onClick={handleImportJson}
              className="w-full min-h-[48px] rounded-xl bg-[#1e2738] hover:bg-purple-600 active:scale-[0.98] text-slate-200 hover:text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all"
            >
              <Upload className="w-4 h-4" />
              Tải cấu hình từ JSON trên
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
