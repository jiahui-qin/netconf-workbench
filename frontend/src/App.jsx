import { useState } from 'react';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import HomePage from './pages/HomePage';
import MessagePage from './pages/MessagePage';
import NotificationPage from './pages/NotificationPage';
import ConfigPage from './pages/ConfigPage';
import YangModelsPage from './pages/YangModelsPage';
import ConnectionManager from './components/ConnectionManager';
import { useI18n } from './context/I18nContext';

const IS_DEMO = import.meta.env.VITE_DEMO === 'true';

function App() {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState('home');
  const [showConnectionManager, setShowConnectionManager] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState(null);

  const renderActivePage = () => {
    switch (activeTab) {
      case 'home':
        return (
          <HomePage
            onManageDevices={() => setShowConnectionManager(true)}
            onNavigate={setActiveTab}
            onSelectDevice={setSelectedDeviceId}
            selectedDeviceId={selectedDeviceId}
          />
        );
      case 'messages':
        return <MessagePage selectedDeviceId={selectedDeviceId} />;
      case 'notifications':
        return <NotificationPage selectedDeviceId={selectedDeviceId} />;
      case 'config':
        return <ConfigPage selectedDeviceId={selectedDeviceId} />;
      case 'yang-models':
        return <YangModelsPage selectedDeviceId={selectedDeviceId} />;
      default:
        return <MessagePage selectedDeviceId={selectedDeviceId} />;
    }
  };

  return (
    <div className="app-shell flex flex-col h-screen text-text">
      {IS_DEMO && (
        <div className="shrink-0 bg-blue-50 text-blue-800 border-b border-blue-100 px-4 py-2 text-center text-xs font-medium">
          {t('common.demoBanner')}
        </div>
      )}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        setShowConnectionManager={setShowConnectionManager}
      />
      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          selectedDeviceId={selectedDeviceId}
          onSelectDevice={setSelectedDeviceId}
        />
        <div className="flex-1 p-5 lg:p-6 overflow-auto main-content">
          {/* 通知页保持常驻挂载：切到其他页时只隐藏不卸载，
              保留订阅列表 / 通知历史 / socket 连接，避免「切走再切回订阅就没了」。
              其他页按 activeTab 条件渲染，沿用 fade-in 动画。 */}
          <div className={activeTab === 'notifications' ? 'h-full' : 'hidden'}>
            <div className="fade-in h-full">
              <NotificationPage selectedDeviceId={selectedDeviceId} />
            </div>
          </div>
          {activeTab !== 'notifications' && (
            <div key={activeTab} className="fade-in h-full">
              {renderActivePage()}
            </div>
          )}
        </div>
      </div>
      {showConnectionManager && (
        <ConnectionManager onClose={() => setShowConnectionManager(false)} />
      )}
    </div>
  );
}

export default App;
