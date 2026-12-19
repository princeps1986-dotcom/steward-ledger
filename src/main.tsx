import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthGate } from './components/auth/AuthGate';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import { AppProviders } from './contexts/AppProviders';
import { openStorage } from './services/storage/storageService';
import { installPrintFit } from './services/printFit';
import { applyStoredTheme } from './services/theme';
import './index.css';

applyStoredTheme();
installPrintFit();

function showFatal(err: unknown): void {
  const root = document.getElementById('root');
  if (!root) return;
  const msg = err instanceof Error ? err.message : String(err);
  root.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText = 'max-width:40rem;margin:4rem auto;padding:1.5rem;border:1px solid #fca5a5;background:#fef2f2;color:#991b1b;font-family:sans-serif;line-height:1.6';
  box.textContent = `데이터를 불러오는 중 오류가 발생했습니다. 데이터는 지워지지 않았습니다. 앱을 닫았다가 다시 실행해 보시고, 계속되면 이 메시지를 알려 주세요. (${msg})`;
  root.appendChild(box);
}

async function bootstrap() {
  try {
    await openStorage();
  } catch (err) {
    // 빈 화면 대신 안내를 보여 줍니다(데이터는 그대로 남아 있고 다음 실행에서 다시 시도).
    showFatal(err);
    return;
  }
  // 브라우저 저장소 자동 정리 대상에서 제외 요청(PC앱의 장부는 ledger.db 파일이라 해당 없음, 옮기기 전 예전 저장소 보호용)
  void navigator.storage?.persist?.();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* 로그인 화면·머리글처럼 페이지 경계 밖에서 난 오류도 흰 화면 대신 안내와 [앱 새로고침]을 보여 줍니다. */}
      <ErrorBoundary>
        <AuthGate>
          <AppProviders>
            <App />
          </AppProviders>
        </AuthGate>
      </ErrorBoundary>
    </StrictMode>,
  );
}

void bootstrap();
