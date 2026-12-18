// 브라우저(시연 웹·개발용 브라우저)의 저장소: 브라우저용 SQLite를 메모리에서 띄워 PC앱과 같은 SQL(ledgerStore.ts)을 씁니다.
// 새로고침하면 비워집니다(시연 데이터는 다시 만들어짐). 파일 저장소(OPFS)는 GitHub Pages가 보낼 수 없는 보안 헤더가 필요해 쓰지 않습니다.
// 이 파일은 PC앱에서는 불리지 않습니다(storageService.openStorage가 브라우저일 때만 동적으로 불러옴).
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createLedgerStore, type LedgerStore, type SqlDb } from './ledgerStore';

export async function openWebLedger(): Promise<LedgerStore> {
  const sqlite3 = await sqlite3InitModule();
  const db = new sqlite3.oo1.DB(':memory:');
  const bind = (params?: readonly unknown[]) => (params && params.length ? (params as never) : undefined);
  const adapter: SqlDb = {
    exec: (sql) => void db.exec(sql),
    run: (sql, params) => void db.exec({ sql, bind: bind(params) }),
    all: <T>(sql: string, params?: readonly unknown[]) => db.selectObjects(sql, bind(params)) as T[],
    tx: <T>(fn: () => T) => db.savepoint(fn),
  };
  return createLedgerStore(adapter);
}
