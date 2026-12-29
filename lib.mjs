/** 동행복권 응답을 앱이 읽는 형식으로 바꾸고 검사해요. 네트워크와 파일은 collect.mjs가 맡아요. */

const HOUR = 3_600_000
const WEEK = 7 * 24 * HOUR

const int = (x, what) => {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x
  if (!Number.isInteger(n)) throw new Error(`${what} 값이 숫자가 아니에요: ${JSON.stringify(x)}`)
  return n
}
const ymd = (x) => {
  const m = /^(\d{4})[-.]?(\d\d)[-.]?(\d\d)$/.exec(String(x))
  if (!m) throw new Error(`날짜 형식이 달라요: ${JSON.stringify(x)}`)
  return `${m[1]}-${m[2]}-${m[3]}`
}
const six = (x, what) => {
  const s = String(x ?? '').padStart(6, '0')
  if (x === null || x === undefined || x === '' || !/^\d{6}$/.test(s)) throw new Error(`${what} 값이 여섯 자리가 아니에요: ${JSON.stringify(x)}`)
  return s
}

export function toLotto(row) {
  const n = int(row.ltEpsd, '로또 회차')
  return {
    n,
    d: ymd(row.ltRflYmd),
    w: [1, 2, 3, 4, 5, 6].map((i) => int(row[`tm${i}WnNo`], `${n}회 번호`)).sort((a, b) => a - b),
    b: int(row.bnsWnNo, `${n}회 보너스`),
    // [당첨 게임 수, 1게임당 당첨금]. 추첨 직후에는 0일 수 있고 다음 실행 때 채워져요.
    p: [1, 2, 3, 4, 5].map((r) => [int(row[`rnk${r}WnNope`] ?? 0, `${n}회 당첨 수`), int(row[`rnk${r}WnAmt`] ?? 0, `${n}회 당첨금`)]),
  }
}

export function toPension(row) {
  const n = int(row.psltEpsd, '연금복권 회차')
  return {
    n,
    d: ymd(row.psltRflYmd),
    group: int(row.wnBndNo, `${n}회 조`),
    num: six(row.wnRnkVl, `${n}회 1등 번호`),
    bonus: six(row.bnsRnkVl, `${n}회 보너스 번호`),
  }
}

/** 연금복권 등수별 당첨 매수. [1등, 2등, …, 7등, 보너스] 순서예요. 아직 집계 전이면 null이에요. */
export function toCounts(body) {
  const rows = body?.data?.result
  if (!Array.isArray(rows)) throw new Error('연금복권 당첨 매수 응답 구조가 달라요')
  if (!rows.length) return null
  const by = new Map(rows.map((r) => [int(r.wnRnk, '등수'), int(r.wnTotalCnt, '당첨 매수')]))
  const cnt = [1, 2, 3, 4, 5, 6, 7, 8].map((r) => by.get(r))
  if (cnt.some((x) => x === undefined || x < 0)) throw new Error('연금복권 당첨 매수에 빠진 등수가 있어요')
  return cnt[6] > 0 ? cnt : null
}

export const GAMES = {
  lotto: {
    name: '로또645',
    file: 'draws.json',
    url: 'https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do?srchLtEpsd=all',
    referer: 'https://www.dhlottery.co.kr/lt645/result',
    rows: (body) => body?.data?.list,
    map: toLotto,
    first: '2002-12-07T20:35:00+09:00',
    core: (d) => [d.d, d.w, d.b],
    check(d) {
      const all = [...d.w, d.b]
      return new Set(all).size === 7 && all.every((x) => x >= 1 && x <= 45) && d.p.flat().every((x) => x >= 0)
    },
  },
  pension: {
    name: '연금복권720+',
    file: 'pension.json',
    url: 'https://www.dhlottery.co.kr/pt720/selectPstPt720WnList.do',
    referer: 'https://www.dhlottery.co.kr/pt720/result',
    countsUrl: (n) => `https://www.dhlottery.co.kr/pt720/selectPstPt720WnInfo.do?srchPsltEpsd=${n}`,
    rows: (body) => body?.data?.result,
    map: toPension,
    first: '2020-05-07T19:05:00+09:00',
    core: (d) => [d.d, d.group, d.num, d.bonus],
    check: (d) => d.group >= 1 && d.group <= 5,
  },
}

/** 지금 결과가 나와 있어야 하는 회차. grace는 추첨 뒤 기다려 주는 시간이에요. */
export function expectedRound(game, now, grace = 0) {
  return Math.floor((now - Date.parse(game.first) - grace) / WEEK) + 1
}

export function parse(game, text) {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`JSON이 아닌 응답이 왔어요: ${text.replace(/\s+/g, ' ').slice(0, 120)}`)
  }
  const rows = game.rows(body)
  if (!Array.isArray(rows) || !rows.length) throw new Error(`응답 구조가 달라요: ${text.slice(0, 120)}`)
  return rows.map(game.map).sort((a, b) => a.n - b.n)
}

/** 새로 받은 목록이 온전하고, 이미 저장한 회차의 번호와 어긋나지 않는지 봐요. */
export function validate(game, draws, previous, now) {
  draws.forEach((d, i) => {
    if (d.n !== i + 1) throw new Error(`${i + 1}회가 빠졌거나 겹쳐요`)
    if (!game.check(d)) throw new Error(`${d.n}회 값이 범위를 벗어났어요: ${JSON.stringify(d)}`)
    if (i && d.d <= draws[i - 1].d) throw new Error(`${d.n}회 추첨일 순서가 이상해요`)
  })
  const last = draws.at(-1)
  if (last.n > expectedRound(game, now)) throw new Error(`${last.n}회는 아직 추첨 전이에요`)
  if (previous.length && last.n < previous.at(-1).n) throw new Error(`최신 회차가 ${previous.at(-1).n}회에서 ${last.n}회로 줄었어요`)
  const byRound = new Map(draws.map((d) => [d.n, d]))
  for (const old of previous) {
    const now_ = byRound.get(old.n)
    if (!now_ || JSON.stringify(game.core(now_)) !== JSON.stringify(game.core(old)))
      throw new Error(`${old.n}회 당첨번호가 저장된 값과 달라요. 직접 확인해 주세요`)
  }
}

export const serialize = (draws, now) =>
  `{"source":"dhlottery.co.kr","updated":"${new Date(now).toISOString()}","draws":[\n${draws.map((d) => JSON.stringify(d)).join(',\n')}\n]}\n`
