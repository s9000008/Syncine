import React, { useEffect, useState } from 'react';
import { Film, Globe, Pin, PinOff } from 'lucide-react';
import Popup from '../popup/Popup';
import { LocalStreamPanel } from './LocalStreamPanel';
import { useTranslation } from '../locales';
import { ThemeSelector } from '../components/ThemeSelector';
import { LanguageSelector } from '../components/LanguageSelector';

export default function SidePanel() {
  const { t } = useTranslation();
  const [activeModeTab, setActiveModeTab] = useState<'web' | 'local'>('local');
  const [preferSidePanel, setPreferSidePanel] = useState<boolean>(false);
  const [pendingJoinRoomId, setPendingJoinRoomId] = useState<string>('');

  const spLabels = (t as any).sidePanel || {
    webSyncTab: '網頁同步',
    localStreamTab: 'P2P 本地串流',
    pinSidePanelTooltip: '點擊套件圖示預設開啟右側列',
    unpinSidePanelTooltip: '恢復點擊套件圖示開啟懸浮視窗',
    pinnedLabel: '已釘選右側',
    popupDefaultLabel: '預設懸浮'
  };

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['syncine_sidepanel_initial_tab', 'syncine_ui_mode'], (res) => {
        if (res?.syncine_sidepanel_initial_tab === 'web' || res?.syncine_sidepanel_initial_tab === 'local') {
          setActiveModeTab(res.syncine_sidepanel_initial_tab);
          chrome.storage.local.remove(['syncine_sidepanel_initial_tab']);
        }
        if (res?.syncine_ui_mode === 'sidepanel') {
          setPreferSidePanel(true);
        }
      });
    }
  }, []);

  const handleToggleDefaultUiMode = () => {
    const next = !preferSidePanel;
    setPreferSidePanel(next);
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'BG_SET_UI_MODE', payload: { preferSidePanel: next } }, () => {});
    }
  };

  return (
    <div className="min-h-screen w-full bg-sc-bg text-sc-text flex flex-col">
      {/* Side Panel 頂部模式切換條 */}
      <div className="sticky top-0 z-30 bg-sc-surface/95 backdrop-blur border-b border-sc-border px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-bold text-sm sc-brand-gradient truncate">{t.app.name}</span>
            <span className="px-1.5 py-0.5 text-[9px] font-bold rounded bg-sc-accent/15 text-sc-accent-text border border-sc-accent/30">
              v3.0.0-exp
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="sidepanel-pin-toggle"
              onClick={handleToggleDefaultUiMode}
              title={preferSidePanel ? spLabels.unpinSidePanelTooltip : spLabels.pinSidePanelTooltip}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-semibold transition cursor-pointer ${
                preferSidePanel
                  ? 'bg-sc-accent/15 border-sc-accent/40 text-sc-accent-text'
                  : 'bg-sc-surface-deep border-sc-border text-sc-text-muted hover:text-sc-text'
              }`}
            >
              {preferSidePanel ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
              <span>{preferSidePanel ? spLabels.pinnedLabel : spLabels.popupDefaultLabel}</span>
            </button>
            {activeModeTab === 'local' && (
              <>
                <ThemeSelector />
                <LanguageSelector />
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 p-1 rounded-xl bg-sc-surface-deep border border-sc-border gap-1">
          <button
            type="button"
            data-testid="sidepanel-tab-web"
            onClick={() => setActiveModeTab('web')}
            className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              activeModeTab === 'web'
                ? 'bg-sc-accent text-white shadow-sm font-bold'
                : 'text-sc-text-muted hover:text-sc-text'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{spLabels.webSyncTab}</span>
          </button>

          <button
            type="button"
            data-testid="sidepanel-tab-local"
            onClick={() => setActiveModeTab('local')}
            className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              activeModeTab === 'local'
                ? 'bg-sc-accent text-white shadow-sm font-bold'
                : 'text-sc-text-muted hover:text-sc-text'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>{spLabels.localStreamTab}</span>
          </button>
        </div>
      </div>

      {/* 主內容視圖 */}
      <div className="flex-1 flex flex-col">
        {activeModeTab === 'web' ? (
          <Popup
            layout="sidepanel"
            onSwitchToLocalStream={(roomId) => {
              if (roomId) setPendingJoinRoomId(roomId);
              setActiveModeTab('local');
            }}
          />
        ) : (
          <LocalStreamPanel
            pendingJoinRoomId={pendingJoinRoomId}
            onConsumePendingJoin={() => setPendingJoinRoomId('')}
          />
        )}
      </div>
    </div>
  );
}
