// Time-driven notifications: deadlines, payments, event countdown, vendor follow-ups and user reminders.
import { all, get, run } from './db.js';
import { eventSettings, expensesWithPayments } from './finance.js';
import { notify, adminIds, eventLink } from './core.js';
import { scanAlerts } from './budget.js';
import { today, addDays, daysBetween } from './util.js';

export function runScheduler(now = new Date()) {
  const t = now.toISOString().slice(0, 10);
  const events = all("SELECT * FROM events WHERE status NOT IN ('archived','cancelled','completed')");
  for (const ev of events) {
    const settings = eventSettings(ev);
    const admins = adminIds(ev.id);
    const members = all('SELECT user_id FROM event_members WHERE event_id=? AND active=1 AND user_id IS NOT NULL', ev.id).map((m) => m.user_id);

    // tasks
    for (const k of all("SELECT t.*, a.name AS an FROM tasks t JOIN activities a ON a.id=t.activity_id WHERE t.event_id=? AND t.status NOT IN ('completed','cancelled') AND t.due_date IS NOT NULL", ev.id)) {
      const to = [k.assignee_id].filter(Boolean);
      if (k.due_date < t) notify([...to, ...admins], { eventId: ev.id, type: 'task_overdue', title: `Task overdue: ${k.name}`, body: `${k.an} — was due ${k.due_date}`, link: eventLink(ev.id, `/activities/${k.activity_id}`), dedupeKey: `task-overdue:${k.id}:${k.due_date}` });
      else if (k.due_date <= addDays(t, 3)) notify(to, { eventId: ev.id, type: 'task_due', title: `Task due soon: ${k.name}`, body: `${k.an} — due ${k.due_date}`, link: eventLink(ev.id, `/activities/${k.activity_id}`), dedupeKey: `task-due:${k.id}:${k.due_date}` });
    }

    // payments
    for (const e of expensesWithPayments(ev.id).filter((x) => x.counts && x.pending > 0 && x.due_date)) {
      const to = [...admins, e.added_by];
      if (e.due_date < t) notify(to, { eventId: ev.id, type: 'payment_overdue', title: `Payment overdue: ${e.title}`, body: `${e.pending / 100} pending since ${e.due_date}`, link: eventLink(ev.id, '/payments'), dedupeKey: `pay-overdue:${e.id}:${e.due_date}` });
      else if (e.due_date <= addDays(t, 3)) notify(to, { eventId: ev.id, type: 'payment_due', title: `Payment due soon: ${e.title}`, body: `${e.pending / 100} due ${e.due_date}`, link: eventLink(ev.id, '/payments'), dedupeKey: `pay-due:${e.id}:${e.due_date}` });
    }

    // event countdown + pending required items
    if (ev.start_date) {
      const left = daysBetween(t, ev.start_date);
      if (settings.reminderDays.includes(left)) notify(members, { eventId: ev.id, type: 'event_approaching', title: `${ev.name} starts in ${left} day${left === 1 ? '' : 's'}`, link: eventLink(ev.id), dedupeKey: `event-soon:${ev.id}:${left}` });
      if (left >= 0 && left <= 7) {
        const n = get('SELECT COUNT(*) AS n FROM required_items WHERE event_id=? AND qty_available<qty_required', ev.id).n;
        if (n) notify(admins, { eventId: ev.id, type: 'items_pending', title: `${n} required item(s) still pending`, body: `${ev.name} starts in ${left} day(s)`, link: eventLink(ev.id), dedupeKey: `items-pending:${ev.id}:${t}` });
      }
    }

    // vendors
    for (const v of all('SELECT * FROM vendors WHERE event_id=?', ev.id)) {
      if (v.next_contact_date && v.next_contact_date <= t) notify(admins, { eventId: ev.id, type: 'vendor_contact', title: `Contact vendor: ${v.name}`, link: eventLink(ev.id, '/vendors'), dedupeKey: `vendor-contact:${v.id}:${v.next_contact_date}` });
      if (v.contract_end_date && v.contract_end_date <= addDays(t, 7)) notify(admins, { eventId: ev.id, type: 'vendor_contract', title: `Contract renewal/expiry: ${v.name}`, body: `Contract ends ${v.contract_end_date}`, link: eventLink(ev.id, '/vendors'), dedupeKey: `vendor-contract:${v.id}:${v.contract_end_date}` });
      if (v.payment_due_date && v.payment_due_date <= addDays(t, 3)) notify(admins, { eventId: ev.id, type: 'payment_due', title: `Vendor payment due: ${v.name}`, body: `Due ${v.payment_due_date}`, link: eventLink(ev.id, '/vendors'), dedupeKey: `vendor-pay:${v.id}:${v.payment_due_date}` });
    }
    scanAlerts(ev.id);
  }

  // user reminders
  for (const rm of all('SELECT * FROM reminders WHERE active=1 AND remind_at<=?', now.toISOString())) {
    notify(rm.recipient_id, { eventId: rm.event_id, type: 'reminder', title: `Reminder: ${rm.description}`, link: eventLink(rm.event_id), dedupeKey: `rem:${rm.id}:${rm.remind_at}` });
    if (rm.frequency === 'once') run('UPDATE reminders SET active=0, last_sent=? WHERE id=?', now.toISOString(), rm.id);
    else {
      const d = new Date(rm.remind_at);
      const step = { daily: 1, weekly: 7, monthly: 30 }[rm.frequency];
      while (d <= now) d.setUTCDate(d.getUTCDate() + step);
      run('UPDATE reminders SET remind_at=?, last_sent=? WHERE id=?', d.toISOString(), now.toISOString(), rm.id);
    }
  }
}

export function startScheduler() {
  const tick = () => { try { runScheduler(); } catch (e) { console.error('scheduler error', e); } };
  setTimeout(tick, 5000);
  return setInterval(tick, 5 * 60 * 1000).unref();
}
export { today };
