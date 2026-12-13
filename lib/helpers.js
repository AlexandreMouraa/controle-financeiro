import { CATEGORIES, DEFAULT_CARDS } from './constants'

export const formatBRL = (n) =>
  (n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

export const monthKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

export const monthLabel = (key) => {
  const [y, m] = key.split('-')
  const d = new Date(parseInt(y), parseInt(m) - 1, 1)
  return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
}

// Rótulo de mês para título/cabeçalho: "Dezembro de 2026". (Em meio de frase
// use monthLabel, que fica minúsculo; text-transform: capitalize gerava "De".)
export const monthTitle = (key) => {
  const s = monthLabel(key)
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export const emptyMonth = () => ({ extras: [], expenses: [] })

export const shiftMonth = (key, delta) => {
  const [y, m] = key.split('-').map(Number)
  return monthKey(new Date(y, m - 1 + delta, 1))
}

// Resumo financeiro de um mês qualquer — mesma lógica usada no dashboard,
// extraída para reuso (mês anterior, sparkline, etc).
export const computeMonthSummary = (data, key) => {
  const md = data.monthlyData[key] || { extras: [], expenses: [] }
  const disabledIds = data.disabledRecurring[key] || []
  const activeRecurring = data.recurring.filter((r) => !disabledIds.includes(r.id))
  const recurringTotal = activeRecurring.reduce((s, e) => s + e.amount, 0)
  const mainIncome = getApplicableIncome(data.incomeHistory, key)
  const totalExtras = md.extras.reduce((s, e) => s + e.amount, 0)
  const totalIncome = mainIncome + totalExtras
  const variableExpensesTotal = md.expenses.reduce((s, e) => s + e.amount, 0)
  const totalExpenses = variableExpensesTotal + recurringTotal
  return {
    mainIncome, totalExtras, totalIncome,
    recurringTotal, variableExpensesTotal, totalExpenses,
    balance: totalIncome - totalExpenses,
  }
}
// Retiradas vigentes (não excluídas) que já ocorreram até o fim de `viewedMonth`,
// da mais recente para a mais antiga.
export const activeWithdrawals = (data, viewedMonth) =>
  (data.withdrawals || [])
    .filter((w) => !w.deletedAt && w.date.slice(0, 7) <= viewedMonth)
    .sort((a, b) => b.date.localeCompare(a.date))

// Progresso de uma meta "valor total em X meses".
// O valor guardado é manual (`currentAmount`, informado pelo usuário) — não é
// mais derivado das sobras de cada mês. As retiradas registradas até o mês
// visualizado são descontadas dele. Retorna null se não há meta.
export const computeGoalProgress = (data, viewedMonth) => {
  const g = data.goal
  if (!g) return null
  const { totalAmount, startMonth, months } = g
  const endMonth = shiftMonth(startMonth, months - 1)

  // Só retiradas vigentes (as excluídas ficam na trilha, mas não contam) e
  // que já aconteceram do ponto de vista do mês que está sendo olhado.
  const withdrawals = activeWithdrawals(data, viewedMonth)
  const withdrawn = withdrawals.reduce((s, w) => s + w.amount, 0)
  const saved = Math.max((g.currentAmount || 0) - withdrawn, 0)

  // Meses que ainda faltam (a partir do mês seguinte ao visualizado, ou do
  // início se a meta ainda não começou), até o fim do período.
  const fromMonth = viewedMonth >= startMonth ? shiftMonth(viewedMonth, 1) : startMonth
  let monthsRemaining = 0
  for (let m = fromMonth; m <= endMonth; m = shiftMonth(m, 1)) monthsRemaining++

  const progress = totalAmount > 0 ? Math.min(saved / totalAmount, 1) : 0
  const remainingAmount = Math.max(totalAmount - saved, 0)
  const requiredRate = monthsRemaining > 0 ? remainingAmount / monthsRemaining : 0

  return {
    totalAmount, startMonth, endMonth, months,
    currentAmount: g.currentAmount || 0,
    saved, withdrawn, withdrawals,
    progress, remainingAmount, monthsRemaining, requiredRate,
    done: saved >= totalAmount && totalAmount > 0,
    isActive: viewedMonth >= startMonth && viewedMonth <= endMonth,
    notStarted: viewedMonth < startMonth,
    ended: viewedMonth > endMonth,
  }
}

export const findCategory = (id) => CATEGORIES.find((c) => c.id === id)
export const findCard = (id) => DEFAULT_CARDS.find((c) => c.id === id)

export const getApplicableIncome = (incomeHistory, month) => {
  if (!incomeHistory || incomeHistory.length === 0) return 0
  const applicable = incomeHistory
    .filter((e) => e.startMonth <= month)
    .sort((a, b) => b.startMonth.localeCompare(a.startMonth))[0]
  return applicable?.amount || 0
}

export const migrateData = (parsed) => {
  let incomeHistory = parsed.incomeHistory
  let monthlyData = parsed.monthlyData || {}

  if (!incomeHistory) {
    incomeHistory = []
    const months = Object.keys(monthlyData).sort()
    let lastAmount = -1
    for (const m of months) {
      const amt = monthlyData[m].mainIncome || 0
      if (amt > 0 && amt !== lastAmount) {
        incomeHistory.push({ startMonth: m, amount: amt })
        lastAmount = amt
      }
    }
    monthlyData = Object.fromEntries(
      Object.entries(monthlyData).map(([m, d]) => {
        const { mainIncome: _legacy, ...rest } = d
        return [m, rest]
      })
    )
  }

  return {
    monthlyData,
    recurring: parsed.recurring || [],
    // Modelo novo: meta única { totalAmount, startMonth, months }.
    // Backups antigos guardavam goals como { 'YYYY-MM': amount } — esse
    // formato não é convertido (a meta é redefinida após restaurar).
    // `initialAmount` era o ponto de partida somado às sobras dos meses; o
    // valor guardado agora é manual, então backups antigos viram currentAmount.
    goal: parsed.goal
      ? { ...parsed.goal, currentAmount: parsed.goal.currentAmount ?? parsed.goal.initialAmount ?? 0 }
      : null,
    withdrawals: parsed.withdrawals || [],
    disabledRecurring: parsed.disabledRecurring || {},
    cards: parsed.cards || [],
    incomeHistory,
    budgets: parsed.budgets || {},
    reserve: parsed.reserve || null,
  }
}

// Gasto do mês por categoria (variáveis + fixas ativas), no formato { cat: total }.
export const spendByCategory = (data, key) => {
  const md = data.monthlyData[key] || { expenses: [], extras: [] }
  const disabledIds = data.disabledRecurring[key] || []
  const activeRecurring = data.recurring.filter((r) => !disabledIds.includes(r.id))
  const out = {}
  for (const e of [...md.expenses, ...activeRecurring]) {
    out[e.category] = (out[e.category] || 0) + e.amount
  }
  return out
}

// Progresso da reserva de emergência. Meta = targetMonths × despesa fixa do mês.
export const computeReserveProgress = (data, key) => {
  const r = data.reserve
  if (!r) return null
  const summary = computeMonthSummary(data, key)
  const monthlyNeed = summary.recurringTotal
  const target = monthlyNeed * r.targetMonths
  const current = r.currentAmount
  const progress = target > 0 ? Math.min(current / target, 1) : (current > 0 ? 1 : 0)
  const monthsCovered = monthlyNeed > 0 ? current / monthlyNeed : 0
  return {
    currentAmount: current,
    targetMonths: r.targetMonths,
    monthlyNeed,
    target,
    progress,
    monthsCovered,
    remaining: Math.max(target - current, 0),
    done: target > 0 && current >= target,
  }
}

// Frases curtas de insight sobre o mês visualizado. Retorna no máx. `limit`.
// tone: 'good' | 'warn' | 'bad' | 'info'. Usado no topo do dashboard.
export const computeInsights = (data, key, limit = 3) => {
  const insights = []
  const cur = computeMonthSummary(data, key)
  const prevKey = shiftMonth(key, -1)
  const prev = computeMonthSummary(data, prevKey)
  const prevMonthName = monthLabel(prevKey).split(' de ')[0]
  const hasPrev = prev.totalIncome > 0 || prev.totalExpenses > 0

  // 1. Vermelho neste mês (e há quanto tempo)
  if (cur.balance < 0) {
    const prev2 = computeMonthSummary(data, shiftMonth(key, -2))
    const twoInRow = prev.balance < 0 && (prev.totalIncome > 0 || prev.totalExpenses > 0)
    const threeInRow = twoInRow && prev2.balance < 0
    insights.push({
      id: 'red',
      tone: 'bad',
      text: threeInRow
        ? 'Você fechou no vermelho 3 meses seguidos. Hora de cortar gastos ou rever a renda.'
        : twoInRow
        ? 'Segundo mês seguido no vermelho. Vale revisar onde dá pra economizar.'
        : `Você gastou ${formatBRL(Math.abs(cur.balance))} a mais do que ganhou este mês.`,
    })
  }

  // 2. Categorias acima do orçamento
  const budgets = data.budgets || {}
  const spend = spendByCategory(data, key)
  const overBudget = Object.entries(budgets)
    .filter(([cat, limitVal]) => limitVal > 0 && (spend[cat] || 0) > limitVal)
    .map(([cat, limitVal]) => ({ cat, over: (spend[cat] || 0) - limitVal }))
    .sort((a, b) => b.over - a.over)
  if (overBudget.length > 0) {
    const top = overBudget[0]
    const catLabel = findCategory(top.cat)?.label || 'categoria'
    insights.push({
      id: 'budget',
      tone: 'warn',
      text: overBudget.length === 1
        ? `${catLabel} passou do orçamento em ${formatBRL(top.over)}.`
        : `${overBudget.length} categorias passaram do orçamento — ${catLabel} é a maior (${formatBRL(top.over)} acima).`,
    })
  }

  // 3. Maior salto de gasto por categoria vs mês anterior
  if (hasPrev) {
    const prevSpend = spendByCategory(data, prevKey)
    let biggest = null
    for (const [cat, val] of Object.entries(spend)) {
      const before = prevSpend[cat] || 0
      if (before > 0 && val > before * 1.3 && val - before >= 50) {
        const jump = (val - before) / before
        if (!biggest || jump > biggest.jump) biggest = { cat, jump, val, before }
      }
    }
    if (biggest) {
      const catLabel = findCategory(biggest.cat)?.label || 'uma categoria'
      insights.push({
        id: 'jump',
        tone: 'warn',
        text: `${catLabel} subiu ${Math.round(biggest.jump * 100)}% vs ${prevMonthName} (${formatBRL(biggest.before)} → ${formatBRL(biggest.val)}).`,
      })
    }
  }

  // 4. Sobrou bem — sugere guardar
  if (cur.balance > 0 && cur.totalIncome > 0) {
    const pct = cur.balance / cur.totalIncome
    if (pct >= 0.2) {
      insights.push({
        id: 'surplus',
        tone: 'good',
        text: `Sobrou ${formatBRL(cur.balance)} (${Math.round(pct * 100)}% da renda) este mês. Que tal guardar na reserva?`,
      })
    }
  }

  return insights.slice(0, limit)
}

const MONTHS_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

// Histórico dos últimos `n` meses terminando em `key` (mais antigo primeiro).
// Cada item: { key, label, receita, despesa, saldo }.
export const computeHistory = (data, key, n = 6) => {
  const out = []
  for (let i = n - 1; i >= 0; i--) {
    const k = shiftMonth(key, -i)
    const s = computeMonthSummary(data, k)
    const m = parseInt(k.split('-')[1], 10) - 1
    out.push({ key: k, label: MONTHS_SHORT[m], receita: s.totalIncome, despesa: s.totalExpenses, saldo: s.balance })
  }
  return out
}

// Dívidas = itens parcelados (despesas fixas + despesas variáveis), com progresso
// derivado de numParcelas + mês de início, calculado para o mês visualizado.
export const deriveDebts = (data, viewedMonth) => {
  const items = []
  for (const r of data.recurring) {
    if (r.parcelado && r.numParcelas > 0) items.push(r)
  }
  const seen = new Set()
  for (const md of Object.values(data.monthlyData || {})) {
    for (const e of md.expenses || []) {
      if (e.parcelado && e.numParcelas > 0 && !seen.has(e.id)) { seen.add(e.id); items.push(e) }
    }
  }
  const [vy, vm] = viewedMonth.split('-').map(Number)
  return items
    .map((it) => {
      const startKey = it.startMonth || (it.date ? it.date.slice(0, 7) : null)
      if (!startKey) return null
      const [sy, sm] = startKey.split('-').map(Number)
      const elapsed = (vy - sy) * 12 + (vm - sm)
      const parcelasPagas = Math.max(0, Math.min(it.numParcelas, elapsed))
      const total = it.amount * it.numParcelas
      const pago = it.amount * parcelasPagas
      const cat = findCategory(it.category)
      return {
        id: it.id,
        nome: it.description,
        cor: cat?.color || '#8a8378',
        amount: it.amount,
        total,
        pago,
        restante: total - pago,
        parcelasTotal: it.numParcelas,
        parcelasPagas,
        dueDay: it.dueDay || null,
        quitada: parcelasPagas >= it.numParcelas,
        startKey,
      }
    })
    .filter(Boolean)
    .sort((a, b) => Number(a.quitada) - Number(b.quitada) || b.restante - a.restante)
}

// Eventos do calendário do mês visualizado: despesas fixas (por dia de vencimento),
// despesas variáveis e ganhos extras (pelo dia da data). Receita principal não tem
// dia definido, então fica de fora do calendário (placeholder na UI).
export const derivePlanning = (data, viewedMonth) => {
  const [y, m] = viewedMonth.split('-').map(Number)
  const daysInMonth = new Date(y, m, 0).getDate()
  const firstDow = new Date(y, m - 1, 1).getDay() // 0=Dom

  const disabledIds = data.disabledRecurring[viewedMonth] || []
  const activeRecurring = data.recurring.filter((r) => !disabledIds.includes(r.id))
  const md = data.monthlyData[viewedMonth] || { expenses: [], extras: [] }

  const events = []
  for (const r of activeRecurring) {
    if (r.dueDay) {
      const cat = findCategory(r.category)
      events.push({ dia: Math.min(r.dueDay, daysInMonth), desc: r.description, tipo: 'despesa', valor: r.amount, cat: cat?.label || 'Outros', fixa: true })
    }
  }
  for (const e of md.expenses) {
    const cat = findCategory(e.category)
    events.push({ dia: new Date(e.date + 'T12:00:00').getDate(), desc: e.description, tipo: 'despesa', valor: e.amount, cat: cat?.label || 'Outros' })
  }
  for (const e of md.extras) {
    events.push({ dia: new Date(e.date + 'T12:00:00').getDate(), desc: e.description, tipo: 'receita', valor: e.amount, cat: 'Ganho extra' })
  }
  events.sort((a, b) => a.dia - b.dia)
  return { daysInMonth, firstDow, events }
}

export const getInstallmentInfo = (item, viewedMonth) => {
  if (!item.parcelado || !item.numParcelas) return null
  let sy, sm
  if (item.startMonth) {
    ;[sy, sm] = item.startMonth.split('-').map(Number)
  } else if (item.date) {
    const d = new Date(item.date + 'T12:00:00')
    sy = d.getFullYear()
    sm = d.getMonth() + 1
  } else {
    return null
  }
  const [vy, vm] = viewedMonth.split('-').map(Number)
  const monthsElapsed = (vy - sy) * 12 + (vm - sm)
  const currentInstallment = Math.min(monthsElapsed + 1, item.numParcelas)
  const remaining = item.numParcelas - currentInstallment
  return { total: item.numParcelas, currentInstallment, remaining }
}
