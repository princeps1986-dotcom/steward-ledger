// 대용량 성능 측정용 시험 데이터: 성도 memberCount명, 주일마다 perWeek건 × weeks주.
// 달마다 만들어 바로 저장하므로 전체 내역을 한꺼번에 메모리에 두지 않습니다. 같은 seed면 늘 같은 데이터입니다.
import type { Donation, Member, OfferingType } from '../../src/contexts/types';
import { KEYS, donationKey, transact } from '../../src/services/storage/storageService';

const SUR = ['김', '이', '박', '최', '정', '강', '조', '윤', '장', '임'];
const GIV = ['민수', '영희', '지훈', '수연', '재훈', '서윤', '하준', '지우', '도윤', '예은', '시우', '유진'];
const TYPE_NAMES = ['십일조', '주일헌금', '감사헌금', '건축헌금', '선교헌금', '구제헌금', '특별헌금', '절기헌금', '사랑의쌀헌금'];
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export interface SeedOptions {
  memberCount?: number;
  perWeek?: number;
  weeks?: number;
  /** 마지막 주일(YYYY-MM-DD) */
  lastSunday?: string;
}

export async function seed({ memberCount = 1500, perWeek = 3850, weeks = 520, lastSunday = '2026-12-13' }: SeedOptions = {}) {
  let s = 12345;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const now = new Date().toISOString();
  const members: Member[] = Array.from({ length: memberCount }, (_, i) => ({
    id: `m${i}`,
    name: SUR[i % 10] + GIV[Math.floor(i / 10) % 12] + (i >= 120 ? String(Math.floor(i / 120)) : ''),
    position: i % 7 === 0 ? '집사' : '',
    phoneLast4: i % 3 ? String(1000 + (i % 9000)) : undefined,
    isFamilyHead: true,
    familyGroupId: `m${i}`,
    isActive: i % 50 !== 0,
    createdAt: now,
    updatedAt: now,
  })) as Member[];
  const types = TYPE_NAMES.map((name, i) => ({ id: `t${i}`, name, displayArea: i < 6 ? 'PRIMARY' : 'DROPDOWN', quickAmounts: [], sortOrder: i + 1, isActive: i < 8 })) as OfferingType[];
  await transact(async () => ({ writes: [{ key: KEYS.members, value: members }, { key: KEYS.offeringTypes, value: types }], result: 0 }), { markDirty: false });

  const [y, m, d] = lastSunday.split('-').map(Number);
  let id = 0;
  let donations = 0;
  let months = 0;
  let ym = '';
  let list: Donation[] = [];
  const flush = async () => {
    if (!list.length) return;
    const key = donationKey(ym);
    const value = list;
    await transact(async () => ({ writes: [{ key, value }], result: 0 }), { markDirty: false });
    donations += list.length;
    months++;
  };
  for (let w = weeks - 1; w >= 0; w--) {
    const date = ymd(new Date(y, m - 1, d - w * 7));
    if (date.slice(0, 7) !== ym) {
      await flush();
      ym = date.slice(0, 7);
      list = [];
    }
    for (let k = 0; k < perWeek; k++) {
      const anon = rnd() < 0.05;
      const mi = Math.floor(rnd() * memberCount);
      list.push({
        id: `d${id++}`,
        date,
        memberId: anon ? null : `m${mi}`,
        donorDisplayName: anon ? `무명${(k % 30) + 1}` : members[mi].name,
        familyGroupIdSnapshot: anon ? null : `m${mi}`,
        offeringTypeId: `t${Math.floor(rnd() ** 2 * 8)}`,
        amount: (1 + Math.floor(rnd() * 30)) * 10000,
        createdAt: now,
      } as Donation);
    }
  }
  await flush();
  return { members: members.length, donations, months };
}
