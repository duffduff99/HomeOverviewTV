import { h, icon, fmtTime, fmtDate, fmtKey, dayKey, addDays, friendly } from "../util.js";

// "Coming Up": calendar events grouped by day, plus an optional to-do panel.
//
// Days are "YYYY-MM-DD" keys in Home Assistant's time zone. All-day dates and
// due dates without a time are plain calendar days and are never converted
// through a time zone (that shifted them a day early when the display's
// computer clock is on UTC but Home Assistant isn't).
const isDateOnly = (v) => typeof v === "string" && v.length === 10;
const parse = (v) => new Date(isDateOnly(v) ? `${v}T12:00:00Z` : v);   // for sorting only
const startKey = (v) => (isDateOnly(v) ? v : dayKey(new Date(v)));
// The last day an event covers: all-day end dates are exclusive (a one-day event ends the next day).
function lastKey(ev) {
  if (!ev.end) return startKey(ev.start);
  if (isDateOnly(ev.end)) return addDays(ev.end, -1) < startKey(ev.start) ? startKey(ev.start) : addDays(ev.end, -1);
  const end = new Date(ev.end);
  return dayKey(new Date(end.getTime() - 1000));   // ending at midnight belongs to the day before
}

function relativeDay(key, todayKey, tomorrowKey) {
  return key === todayKey ? "Today" : key === tomorrowKey ? "Tomorrow" : null;
}

function buildDays(cfg, c, maxColumns) {
  const data = c.data.calendar?.[cfg.id];
  const todayKey = dayKey(new Date());
  const tomorrowKey = addDays(todayKey, 1);
  const events = [];
  for (const [entity, list] of Object.entries(data || {})) {
    const calCfg = (cfg.calendars || []).find((x) => x.entity === entity) || {};
    for (const ev of list) {
      const first = startKey(ev.start), last = lastKey(ev);
      if (last < todayKey) continue;                        // already over
      events.push({ ...ev, allDay: isDateOnly(ev.start), startDate: parse(ev.start),
        // An event that started earlier and is still going shows under today.
        key: first < todayKey ? todayKey : first, first, last,
        calendar: calCfg.name || friendly(c.st(entity), entity), color: calCfg.color });
    }
  }
  // By day; within a day, all-day and ongoing events first, then by start time.
  events.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    || (b.allDay - a.allDay) || (a.startDate - b.startDate));
  const days = new Map();
  for (const ev of events.slice(0, cfg.max_events || 8)) {
    if (!days.has(ev.key)) days.set(ev.key, []);
    days.get(ev.key).push(ev);
  }
  if (!days.size) {
    return [h("div.panel.cal-empty", icon("calendar", "cal-empty-icon"),
      h("div", "Nothing on the calendar"), h("div.metric-sub", `for the next ${cfg.days || 7} days`))];
  }
  const until = (ev, key) => {
    if (ev.last <= key) return null;
    const nextWeek = addDays(key, 6);
    return `Until ${fmtKey(ev.last, ev.last <= nextWeek ? { weekday: "long" } : { weekday: "short", month: "short", day: "numeric" })}`;
  };
  return [...days.entries()].slice(0, maxColumns).map(([key, dayEvents]) => {
    const rel = relativeDay(key, todayKey, tomorrowKey);
    return h(`div.panel.cal-day${key === todayKey ? ".is-today" : ""}`,
      h("div.cal-head",
        h("div.cal-weekday", fmtKey(key, { weekday: "long" })),
        h("div.cal-date", fmtKey(key, { month: "long", day: "numeric" }),
          rel ? h("span.cal-rel", rel) : null)),
      h("div.cal-events", dayEvents.map((ev) => {
        const ongoing = ev.first < key;
        const when = ev.allDay ? (ongoing ? "Ongoing" : "All day")
          : ongoing ? `Since ${fmtDate(ev.startDate, { weekday: "short" })} ${fmtTime(ev.startDate)}` : fmtTime(ev.startDate);
        const meta = until(ev, key) || ev.location || (cfg.calendars?.length > 1 ? ev.calendar : null);
        return h("div.cal-event", ev.color ? { style: `--cal-color:${ev.color}` } : null,
          h("div.cal-time", when),
          h("div.cal-body", h("div.cal-title", ev.summary || "Event"), meta ? h("div.cal-meta", meta) : null));
      })));
  });
}

function dueInfo(due) {
  if (!due) return null;
  const d = parse(due);
  if (isNaN(d)) return null;
  const todayKey = dayKey(new Date());
  const key = startKey(due);
  const timeText = isDateOnly(due) ? "" : ` · ${fmtTime(d)}`;
  if (key < todayKey) return { text: `Overdue · ${fmtKey(key, { month: "short", day: "numeric" })}`, cls: "overdue" };
  if (key === todayKey) return { text: `Today${timeText}`, cls: "today" };
  const rel = relativeDay(key, todayKey, addDays(todayKey, 1));
  return { text: (rel || fmtKey(key, { weekday: "short", month: "short", day: "numeric" })) + timeText, cls: "" };
}

function buildTasks(cfg, c) {
  const data = c.data.todo?.[cfg.id] || {};
  const lists = (cfg.todo_lists || []).map((t) => {
    const items = [...(data[t.entity] || [])].sort((a, b) => {
      if (a.due && b.due) return parse(a.due) - parse(b.due);
      return a.due ? -1 : b.due ? 1 : 0;   // dated tasks first, then the list's own order
    });
    return { name: t.name || friendly(c.st(t.entity), t.entity), items };
  });
  const total = lists.reduce((n, l) => n + l.items.length, 0);
  let budget = cfg.max_tasks || 10;
  const groups = lists.filter((l) => l.items.length).map((l) => {
    const shown = l.items.slice(0, Math.max(0, budget));
    budget -= shown.length;
    return h("div.task-group",
      lists.length > 1 ? h("div.task-list-name", l.name) : null,
      shown.map((it) => {
        const due = dueInfo(it.due);
        return h("div.task", h("span.task-check"),
          h("div.task-body", h("div.task-title", it.summary || "Task"),
            due ? h(`div.task-due${due.cls ? "." + due.cls : ""}`, due.text) : null));
      }),
      l.items.length > shown.length ? h("div.task-more", `+ ${l.items.length - shown.length} more`) : null);
  });
  const title = lists.length === 1 ? lists[0].name : "To do";
  return h("div.panel.tasks-panel",
    h("div.panel-head", h("div.panel-title", title), total ? h("span.task-count", `${total} open`) : null),
    total ? h("div.task-groups", groups)
      : h("div.tasks-empty", h("span.task-check.done"), h("div", "All done")));
}

export function create(cfg) {
  const hasCal = (cfg.calendars || []).length > 0;
  const hasTasks = (cfg.todo_lists || []).length > 0;
  const days = h("div.cal-days");
  const el = h(`section.screen.screen-calendar${hasTasks ? ".with-tasks" : ""}${hasCal ? "" : ".tasks-only"}`,
    hasCal ? days : null);
  let tasksEl = null;
  let lastCal, lastTodo;

  function update(c) {
    const cal = c.data.calendar?.[cfg.id];
    const todo = c.data.todo?.[cfg.id];
    if (hasCal && cal !== lastCal) {
      lastCal = cal;
      days.replaceChildren(...buildDays(cfg, c, hasTasks ? 3 : 4));
    }
    if (hasTasks && todo !== lastTodo) {
      lastTodo = todo;
      const next = buildTasks(cfg, c);
      if (tasksEl) tasksEl.replaceWith(next); else el.append(next);
      tasksEl = next;
    }
  }
  return { el, update };
}
