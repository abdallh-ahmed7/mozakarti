"use strict";
/* ---------- Data layer ---------- */
function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxx-xxxx-4xxx-yxxx-xxxxxx'.replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0;
    var v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
var STORAGE_KEY = 'mozakarti-v1';
var SEED_VERSION = 2; /* bump when a fresh Drive inventory ships; merge runs by URL */
function loadState(seedData) {
  try {
    var raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      var normalized = validateImport(JSON.parse(raw));
      if (normalized) {
        var migrated = migrateToReal(normalized);
        migrated = mergeSeedUpdate(migrated);
        saveState(migrated);
        return migrated;
      }
    }
  } catch (e) { /* fall through to seed */ }
  saveState(seedData);
  return seedData;
}
/* When a newer Drive inventory ships (SEED_VERSION bumped), merge it into the
   user's data by Drive URL: new files arrive unchecked, existing files keep
   done/note/priority/plan state, files removed from Drive are kept only if
   the user touched them (or added them) and flagged removedFromSeed. */
/* Seed v2 correction: the first inventory misread System Analysis
   "CHAPTER 3 - 50 MCQ By Badr.pdf" (Questions & Summaries) as a duplicate of
   Slides/Ch_3.pdf, giving both items the Ch_3 URL. Rewrite the old item in
   place before the generic merge so user state (done/note/priority/plan)
   carries onto the single corrected item instead of the merge adding a fresh
   copy and keeping the touched duplicate as removedFromSeed. */
function applySeedCorrectionV2(state) {
  var dupUrl = 'https://drive.google.com/file/d/1ZBOCXiQiUR_GMgD2Nsmb3bWi0x_zzPc4/view';
  var fixedUrl = 'https://drive.google.com/file/d/19GUbSnLYPRerul5cYjfoHVAZIOThz7w_/view';
  var fixedTitle = 'CHAPTER 3 - 50 MCQ By Badr.pdf';
  state.subjects.forEach(function (subj) {
    if (subj.name !== 'System Analysis') return;
    var lectures = subj.lectures || [];
    var oldItem = null, fixedItem = null;
    lectures.forEach(function (lec) {
      if (lec.category === 'Questions & Summaries' && lec.url === dupUrl) oldItem = lec;
      if (lec.url === fixedUrl) fixedItem = lec;
    });
    if (!oldItem) return;
    if (fixedItem && fixedItem !== oldItem) {
      /* Corrected item already present (e.g. added by hand): fold the old
         duplicate's state into it and drop the duplicate. */
      if (oldItem.done && !fixedItem.done) {
        fixedItem.done = true;
        fixedItem.doneAt = oldItem.doneAt || fixedItem.doneAt;
      }
      if (oldItem.note && fixedItem.note && fixedItem.note !== oldItem.note) {
        fixedItem.note = fixedItem.note + '\n' + oldItem.note;
      } else if (oldItem.note) {
        fixedItem.note = oldItem.note;
      }
      fixedItem.priority = !!(fixedItem.priority || oldItem.priority);
      if (!fixedItem.plannedDate) fixedItem.plannedDate = oldItem.plannedDate;
      subj.lectures = lectures.filter(function (lec) { return lec !== oldItem; });
      return;
    }
    oldItem.url = fixedUrl;
    if (!oldItem.titleEdited) oldItem.title = fixedTitle;
    oldItem.removedFromSeed = false;
  });
}
function mergeSeedUpdate(state) {
  if (!state.realData || !(state.seedVersion < SEED_VERSION)) return state;
  if (state.seedVersion < 2) applySeedCorrectionV2(state);
  var fresh = buildRealSubjects();
  var byName = {};
  state.subjects.forEach(function (s) { byName[s.name] = s; });
  fresh.forEach(function (fs) {
    var existing = byName[fs.name];
    if (!existing) { state.subjects.push(fs); return; }
    existing.lectures = mergeSeedItems(existing.lectures, fs.lectures);
  });
  state.seedVersion = SEED_VERSION;
  return state;
}
function mergeSeedItems(existingLectures, seedLectures) {
  var queues = {};
  existingLectures.forEach(function (lec) {
    var key = lec.url ? 'u:' + lec.url : 't:' + (lec.category || '') + '|' + lec.title;
    (queues[key] = queues[key] || []).push(lec);
  });
  var used = {};
  var merged = seedLectures.map(function (seedLec) {
    var key = seedLec.url ? 'u:' + seedLec.url : 't:' + (seedLec.category || '') + '|' + seedLec.title;
    var q = queues[key];
    if ((!q || !q.length) && seedLec.url) {
      /* Drive file replaced -> new ID: fall back to category+title */
      var alt = Object.keys(queues).filter(function (k) { return queues[k].length; });
      for (var ai = 0; ai < alt.length; ai++) {
        var cand = queues[alt[ai]][0];
        if (cand.category === seedLec.category && cand.title === seedLec.title && !cand.titleEdited) {
          q = queues[alt[ai]];
          break;
        }
      }
    }
    if (q && q.length) {
      var match = q.shift();
      used[match.id] = true;
      if (!match.titleEdited) {
        match.title = seedLec.title;
        match.category = seedLec.category;
        match.url = seedLec.url;
      }
      match.removedFromSeed = false;
      return match;
    }
    return seedLec;
  });
  existingLectures.forEach(function (lec) {
    if (used[lec.id]) return;
    var touched = lec.done || lec.note || lec.priority || lec.plannedDate ||
      lec.titleEdited || lec.userAdded;
    if (touched) {
      lec.removedFromSeed = true;
      merged.push(lec);
    }
  });
  return merged;
}
var saveFailed = false;
function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (saveFailed) {
      saveFailed = false;
      var okCard = document.getElementById('saveErrorCard');
      if (okCard) { okCard.classList.add('hidden'); okCard.innerHTML = ''; }
    }
  } catch (e) {
    /* Never swallow this: if saving fails (storage full, private mode),
       progress would silently vanish on reload. Warn once, visibly. */
    saveFailed = true;
    var card = document.getElementById('saveErrorCard');
    if (card && card.classList.contains('hidden')) {
      card.innerHTML = '<div class="banner-title">تنبيه: الحفظ مش شغال</div>' +
        '<div class="meta">المتصفح رفض يحفظ تقدمك، ممكن التخزين مليان أو أنت في وضع التصفح الخاص. ' +
        'اللي هتعمله دلوقتي ممكن يضيع لما تقفل الصفحة، فصدّر نسخة احتياطية من «تصدير البيانات» وفضّي مساحة في المتصفح.</div>';
      card.classList.remove('hidden');
    }
  }
}
function progressOf(subject) {
  var lectures = subject.lectures || [];
  var total = lectures.length;
  var done = lectures.filter(function (l) { return l.done; }).length;
  return { done: done, total: total, percent: total ? Math.round(done / total * 100) : 0 };
}
function nextLecture(subject) {
  var lectures = (subject && subject.lectures) || [];
  var i, lec;
  for (i = 0; i < lectures.length; i++) {
    lec = lectures[i];
    if (lec && !lec.done && typeof lec.title === 'string' && !/^All[\s_]/i.test(lec.title)) return lec;
  }
  for (i = 0; i < lectures.length; i++) {
    if (lectures[i] && !lectures[i].done) return lectures[i];
  }
  return null;
}
/* Grouping by category (percent rounded) */
function groupByCategory(lectures) {
  lectures = lectures || [];
  var groups = [];
  var indexMap = {};
  for (var i = 0; i < lectures.length; i++) {
    var lec = lectures[i];
    var cat = lec && lec.category ? lec.category : '';
    if (!indexMap.hasOwnProperty(cat)) {
      indexMap[cat] = groups.length;
      groups.push({ category: cat, items: [], done: 0, total: 0, percent: 0 });
    }
    var grp = groups[indexMap[cat]];
    grp.items.push(lec);
    grp.total++;
    if (lec && lec.done) grp.done++;
  }
  for (var j = 0; j < groups.length; j++) {
    var g = groups[j];
    g.percent = g.total ? Math.round(g.done / g.total * 100) : 0;
  }
  return groups;
}
function categoryProgress(subject, category) {
  var lectures = (subject && subject.lectures) || [];
  var cat = category || '';
  var done = 0, total = 0;
  for (var i = 0; i < lectures.length; i++) {
    var lec = lectures[i];
    var lecCat = lec && lec.category ? lec.category : '';
    if (lecCat === cat) {
      total++;
      if (lec.done) done++;
    }
  }
  return { done: done, total: total, percent: total ? Math.round(done / total * 100) : 0 };
}
function sortedTasks(tasks) {
  return tasks.slice().sort(function (a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.dueDate && b.dueDate) return 1; /* undated tasks go last */
    if (a.dueDate && !b.dueDate) return -1;
    if (a.dueDate < b.dueDate) return -1;
    if (a.dueDate > b.dueDate) return 1;
    return 0;
  });
}
function isOverdue(task, todayISO) { return !task.done && task.dueDate && task.dueDate < todayISO; }
function overallProgress(state) {
  var total = 0, done = 0;
  state.subjects.forEach(function (s) {
    var p = progressOf(s); total += p.total; done += p.done;
  });
  return { done: done, total: total, percent: total ? Math.round(done / total * 100) : 0 };
}
function searchAll(state, query) {
  var q = (query || '').trim().toLowerCase();
  var result = { subjects: [], lectures: [], tasks: [] };
  if (q === '') return result;
  state.subjects.forEach(function (subj) {
    if ((subj.name || '').toLowerCase().indexOf(q) !== -1) result.subjects.push(subj);
    (subj.lectures || []).forEach(function (lec) {
      if ((lec.title || '').toLowerCase().indexOf(q) !== -1 ||
          (lec.note || '').toLowerCase().indexOf(q) !== -1 ||
          (lec.category || '').toLowerCase().indexOf(q) !== -1 ||
          (lec.priority && ('مهم'.indexOf(q) !== -1 || q === 'important')) ||
          (lec.plannedDate && lec.plannedDate === dateKey(new Date()) &&
            ('النهاردة'.indexOf(q) !== -1 || 'خطة'.indexOf(q) !== -1))) {
        result.lectures.push({ subject: subj, lecture: lec });
      }
    });
  });
  state.tasks.forEach(function (task) {
    if ((task.title || '').toLowerCase().indexOf(q) !== -1) result.tasks.push(task);
  });
  return result;
}
function lecturesDoneThisWeek(state, now) {
  if (!(now instanceof Date)) now = new Date();
  var offset = (now.getDay() + 1) % 7; /* days back to Saturday */
  var weekStart = new Date(now);
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - offset);
  var count = 0;
  state.subjects.forEach(function (subj) {
    (subj.lectures || []).forEach(function (lec) {
      if (lec.done && lec.doneAt) {
        var doneAt = new Date(lec.doneAt);
        if (!isNaN(doneAt.getTime()) && doneAt >= weekStart && doneAt <= now) count++;
      }
    });
  });
  return count;
}
/* Date/streak/plan/reminder helpers (local dates, not UTC) */
function dateKey(date) {
  var d = date instanceof Date ? date : new Date(date);
  var m = d.getMonth() + 1, day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}
function addDaysKey(key, delta) {
  var parts = key.split('-');
  var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  d.setDate(d.getDate() + delta);
  return dateKey(d);
}
function computeStreak(activityDays, todayKey) {
  var set = {};
  (activityDays || []).forEach(function (d) { if (d) set[d] = true; });
  var sorted = Object.keys(set).sort();
  var best = 0, run = 0, prev = null;
  sorted.forEach(function (day) {
    run = (prev && addDaysKey(prev, 1) === day) ? run + 1 : 1;
    if (run > best) best = run;
    prev = day;
  });
  var cursor = set[todayKey] ? todayKey : addDaysKey(todayKey, -1);
  var current = 0;
  while (set[cursor]) { current++; cursor = addDaysKey(cursor, -1); }
  return { current: current, best: best };
}
function reminderTasks(tasks, todayKey) {
  var out = { overdue: [], today: [], tomorrow: [] };
  var tomorrowKey = addDaysKey(todayKey, 1);
  (tasks || []).forEach(function (t) {
    if (t.done || !t.dueDate) return;
    if (t.dueDate < todayKey) out.overdue.push(t);
    else if (t.dueDate === todayKey) out.today.push(t);
    else if (t.dueDate === tomorrowKey) out.tomorrow.push(t);
  });
  return out;
}
function planItems(state, dayKey) {
  var items = [], done = 0;
  state.subjects.forEach(function (subj) {
    (subj.lectures || []).forEach(function (lec) {
      if (lec.plannedDate === dayKey) {
        items.push({ subject: subj, lecture: lec });
        if (lec.done) done++;
      }
    });
  });
  return { items: items, done: done, total: items.length };
}
function priorityItems(state) {
  var items = [];
  state.subjects.forEach(function (subj) {
    (subj.lectures || []).forEach(function (lec) {
      if (lec.priority && !lec.done) items.push({ subject: subj, lecture: lec });
    });
  });
  return items;
}
function validateImport(data) {
  if (!data || typeof data !== 'object') return null;
  if (!Array.isArray(data.subjects) || !Array.isArray(data.tasks)) return null;
  var out = {
    subjects: [], tasks: [], sessions: [], realData: !!data.realData,
    seedVersion: typeof data.seedVersion === 'number' ? data.seedVersion : SEED_VERSION,
    activityDays: Array.isArray(data.activityDays)
      ? data.activityDays.filter(function (d) { return typeof d === 'string'; }) : [],
    focusMinutes: (data.focusMinutes && typeof data.focusMinutes === 'object') ? data.focusMinutes : {},
    pomoSubjectId: data.pomoSubjectId != null ? data.pomoSubjectId : null,
    notifiedOn: typeof data.notifiedOn === 'string' ? data.notifiedOn : ''
  };
  data.subjects.forEach(function (rawSubj) {
    if (!rawSubj || typeof rawSubj !== 'object') return;
    if (rawSubj.id == null || typeof rawSubj.name !== 'string') return;
    var subj = { id: rawSubj.id, name: rawSubj.name, lectures: [] };
    (Array.isArray(rawSubj.lectures) ? rawSubj.lectures : []).forEach(function (rawLec) {
      if (!rawLec || typeof rawLec !== 'object') return;
      if (rawLec.id == null || typeof rawLec.title !== 'string') return;
      subj.lectures.push({
        id: rawLec.id,
        title: rawLec.title,
        done: !!rawLec.done,
        doneAt: rawLec.doneAt ? String(rawLec.doneAt) : null,
        note: typeof rawLec.note === 'string' ? rawLec.note : '',
        category: typeof rawLec.category === 'string' ? rawLec.category : '',
        url: typeof rawLec.url === 'string' ? rawLec.url : '',
        priority: !!rawLec.priority,
        plannedDate: typeof rawLec.plannedDate === 'string' ? rawLec.plannedDate : null,
        titleEdited: !!rawLec.titleEdited,
        userAdded: !!rawLec.userAdded,
        removedFromSeed: !!rawLec.removedFromSeed
      });
    });
    out.subjects.push(subj);
  });
  data.tasks.forEach(function (rawTask) {
    if (!rawTask || typeof rawTask !== 'object') return;
    if (rawTask.id == null || typeof rawTask.title !== 'string') return;
    out.tasks.push({
      id: rawTask.id,
      title: rawTask.title,
      subjectId: rawTask.subjectId != null ? rawTask.subjectId : null,
      dueDate: rawTask.dueDate != null ? String(rawTask.dueDate) : '',
      done: !!rawTask.done
    });
  });
  if (Array.isArray(data.sessions)) {
    data.sessions.forEach(function (rawSes) {
      if (!rawSes || typeof rawSes !== 'object') return;
      if (rawSes.id == null || rawSes.subjectId == null ||
          typeof rawSes.day !== 'number' || rawSes.day < 0 || rawSes.day > 6 ||
          typeof rawSes.time !== 'string') return;
      out.sessions.push({
        id: rawSes.id, subjectId: rawSes.subjectId,
        day: rawSes.day, time: rawSes.time
      });
    });
  }
  return out;
}
/* Pomodoro: deadline-based so background tabs stay accurate */
function createPomodoro(onTick, onPhaseEnd) {
  var FOCUS_SECONDS = 25 * 60;
  var BREAK_SECONDS = 5 * 60;
  var phase = 'focus';
  var secondsLeft = FOCUS_SECONDS;
  var running = false;
  var intervalId = null;
  var deadline = 0;
  function phaseLength() { return phase === 'focus' ? FOCUS_SECONDS : BREAK_SECONDS; }
  function tick() {
    secondsLeft = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    if (secondsLeft <= 0) {
      var finished = phase;
      phase = phase === 'focus' ? 'break' : 'focus';
      secondsLeft = phaseLength();
      deadline = Date.now() + secondsLeft * 1000;
      if (typeof onPhaseEnd === 'function') onPhaseEnd(finished);
    }
    if (typeof onTick === 'function') onTick(secondsLeft, phase);
  }
  return {
    start: function () {
      if (running) return;
      running = true;
      deadline = Date.now() + secondsLeft * 1000;
      intervalId = setInterval(tick, 250);
      if (typeof onTick === 'function') onTick(secondsLeft, phase);
    },
    pause: function () {
      if (!running) return;
      secondsLeft = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      clearInterval(intervalId);
      intervalId = null;
      running = false;
    },
    reset: function () {
      this.pause();
      phase = 'focus';
      secondsLeft = FOCUS_SECONDS;
      if (typeof onTick === 'function') onTick(secondsLeft, phase);
    },
    getState: function () {
      return { phase: phase, secondsLeft: secondsLeft, running: running, started: secondsLeft !== phaseLength() };
    }
  };
}

/* ---------- Seed data: real Drive files (117 items, 5 subjects) ---------- */
function isoPlus(days) {
  var d = new Date(); d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
var REAL_SUBJECTS = [{"name": "CS", "items": [["Lecs", "All Notes.pdf", "https://drive.google.com/file/d/1fsI9XGgybbH-030jkP9O8Uypo5Mybeho/view", 0], ["Lecs", "Lecture 0.pdf", "https://drive.google.com/file/d/1z9ds7FdcfnUMMda9UjZI1qOOgFf7kkJI/view", 1], ["Lecs", "Lecture 1.pdf", "https://drive.google.com/file/d/1PRW1tNVXp7b-EaAd3TRNXMcqLOPsRh2i/view", 1], ["Lecs", "Lecture 2.pdf", "https://drive.google.com/file/d/1z9XM30yF-qofpxtkoM9dwEKLddu6vxJg/view", 1], ["Lecs", "Lecture 3.pdf", "https://drive.google.com/file/d/1pha-JMOm5loxDslIDtgNRrbkv5iTU-2D/view", 1], ["Lecs", "Lecture 4.pdf", "https://drive.google.com/file/d/1xIKkQvB4Lrjp99bGFYr08OE2HQrGx_L2/view", 1], ["Lecs", "Lecture 5.pdf", "https://drive.google.com/file/d/1keZE5FcMDRovVs90L7Z-LKFTpR-7qL4j/view", 1], ["Lecs", "Lecture 6.pdf", "https://drive.google.com/file/d/149NetTo_O1EV4VSF74JrdbdsZ8jQY2nA/view", 1], ["Lecs", "Lecture 7.pdf", "https://drive.google.com/file/d/11LB__Qe0w3C43ySOctMiqA7vCc9C7si4/view", 1], ["Lecs", "Lecture 08.pdf", "https://drive.google.com/file/d/1buJ-x2qfDUOxgaStifgU1noDCU7Bs-8A/view", 1], ["Lecs", "Lecture 9.pdf", "https://drive.google.com/file/d/1FC3MzQ9P-tWcWMHO3N8UNponh34VhUQz/view", 0], ["Lecs", "Lecture 10.pdf", "https://drive.google.com/file/d/1_gYXfHu18BCBuqZGppHGB3Y16AoxnpDJ/view", 0], ["Lecs", "Lecture 11.pdf", "https://drive.google.com/file/d/1VlD7SK5xj8-5RNWltbG11KlmsW_s4yEF/view", 0], ["Lecs", "Lecture 12.pdf", "https://drive.google.com/file/d/1bnUi2Ic5WRNlz2ntmpvdF6bknyGsG9BU/view", 0], ["Sections", "CS Section -3.pdf", "https://drive.google.com/file/d/1RcERrOGPVfuUN5KgfCdOWA3q2BB_Zxwj/view", 0], ["Sections", "CS Section -4.pdf", "https://drive.google.com/file/d/10SNW8bxRy86j3R6NdRO_T-XxUKx4VqOe/view", 0], ["Sections", "Functions_Recursion.pdf", "https://drive.google.com/file/d/14Laxu-aQ9fxwKq_tCkzNyc5CHVCsL4Ko/view", 0], ["Sections", "Sheet 6 _ Functions.pdf", "https://drive.google.com/file/d/1VPIzAtCcP9nnSJ7tOHDBz1-z1SQHhN6S/view", 0], ["Sections", "Loops in C for and while and do while .pdf", "https://drive.google.com/file/d/1BFYUqibulvShll-vp2aAJXQ4CNClsD3X/view", 0], ["Sections", "loops in C .pdf", "https://drive.google.com/file/d/1BVIw0DzVpju95b3bO6ojtBNN-uJDr4UA/view", 0], ["Sheets", "Sheet 1.pdf", "https://drive.google.com/file/d/1ETUmH3dHC6e91iHojgPehvy-qjvd0HIY/view", 0], ["Sheets", "Sheet 2.pdf", "https://drive.google.com/file/d/1r8PU4V_ixYXRcedShf8ikZpLstcoxUel/view", 0], ["Sheets", "Sheet 3.pdf", "https://drive.google.com/file/d/1wNCY2gR7Mi1E1sWyG_1RdINDuIxajv42/view", 0], ["Sheets", "Sheet 4.pdf", "https://drive.google.com/file/d/1KmTOrvcHcPSZI8jcUxnEehaaXYNwiyh3/view", 0], ["Sheets", "Sheet 5.pdf", "https://drive.google.com/file/d/1RoZuuEupI2RpMgYVua35G3f5_SVqS92T/view", 0], ["Sheets", "Sheet 6.pdf", "https://drive.google.com/file/d/1IIdkKDJv51SQtgGVkVyBvHU8ia355jbo/view", 0], ["Sheets", "Sheet 7.pdf", "https://drive.google.com/file/d/1UszX2bqNnt4RRaWiaG71WI8-ULaaOjEf/view", 0], ["Sheets", "فورم تسليم الشيتات (CS)", "https://docs.google.com/document/d/1dVRsX-6fz_axXGq1pYnYzroQSrlMu-F6z0mdAamzyJs/edit", 0]]}, {"name": "DATA Communication", "items": [["Lectures Slides", "All Dc Slides.pdf", "https://drive.google.com/file/d/1HFSxqyS2Byd6euoQIyC2pSKaui8gHSGL/view", 0], ["Lectures Slides", "DC_Lecture_01.pdf", "https://drive.google.com/file/d/1dy7TUn9VzVvwSeNT6CoFRQvIXMWslGNK/view", 1], ["Lectures Slides", "DC_Lecture_02.pdf", "https://drive.google.com/file/d/1JKVQGlhpvsu0FwFF02KNXwYergediCv6/view", 1], ["Lectures Slides", "DC_Lecture_03.pdf", "https://drive.google.com/file/d/1G71XIhryA5FA_eXyNtLFD1uWjhV5dyaX/view", 1], ["Lectures Slides", "DC_Lecture_04.pdf", "https://drive.google.com/file/d/1uz0OlCzuBFYC01kDBQLRDxfiCMn6VAyO/view", 1], ["Lectures Slides", "DC_Lecture_05.pdf", "https://drive.google.com/file/d/1XqKizza_uJUoEXF2qpWrlFmY2CkTe1iG/view", 1], ["Lectures Slides", "DC_Lecture_06.pdf", "https://drive.google.com/file/d/1lCmD1sWr6o_93PU3hl-sERoczP8LWEgJ/view", 0], ["Lectures Slides", "DC_Lecture_07.pdf", "https://drive.google.com/file/d/1HNbM50I3C4lSse3NBVGkddYD7JpBNsJU/view", 0], ["Questions", "Lecture 1 & 2 Questions .pdf", "https://drive.google.com/file/d/1nZXqTF6Kl3XyiJkKSj0Mn7lR7UfEDij_/view", 0], ["Questions", "Lecture 3 Questions .pdf", "https://drive.google.com/file/d/13vLqkmehhS1ms2DHQnG6ddm60rvftGMh/view", 0], ["Questions", "Lecture 4 - Questions .pdf", "https://drive.google.com/file/d/1wtuQcDtrX299mnpXWqarSDiL3p9ZC1rg/view", 0], ["Questions", "Lecture 5 - Questions .pdf", "https://drive.google.com/file/d/1XKE1ZhOaTC5OfohS5GGGFz7pLR-A1x8e/view", 0], ["Questions", "Lecture 6 Questions .pdf", "https://drive.google.com/file/d/1H0PSkpXyJckVTEKbiSQJFNAZOm-2HWfg/view", 0], ["Questions", "Lecture 7 Questions .pdf", "https://drive.google.com/file/d/1reTzNW-2m97TC1xaLvujqVsGSExlw6po/view", 0], ["Sheets", "Sheet_1.pdf", "https://drive.google.com/file/d/12US-i1u0Bc_QsFzKpADZyvhRgxYw109c/view", 0], ["Sheets", "Sheet 2 .pdf", "https://drive.google.com/file/d/1PKF74qM6BtETIx31UIyaxwMrFblBYJv5/view", 0], ["Sheets", "Sheet 4.pdf", "https://drive.google.com/file/d/1BY64cyenChbDDBWVa8JDqiqQIJPkjNAk/view", 0], ["Sheets", "Sheet 5.pdf", "https://drive.google.com/file/d/1p34-ttA55Gjpn13AbmhHWOEdnTsxrvKa/view", 0]]}, {"name": "DataBase", "items": [["Slides", "All Midterm Db Slides.pdf", "https://drive.google.com/file/d/1tuVQFA8UsTtqPIFCSN-_09JWJijK-0ny/view", 0], ["Slides", "ALL_DB1_SLIDES.pdf", "https://drive.google.com/file/d/1tAkq_8sDbSUgYEbXuQrNh2JcvBeiBonv/view", 0], ["Slides", "Db Lec [ 1 ~ 4 ]", "https://drive.google.com/file/d/1p4gapnN8Dg7wBCuGGLRsKaZRAhRd5jG1/view", 0], ["Slides", "Db Lec [5].pdf", "https://drive.google.com/file/d/10SUwH4Sg3K2aHparoe4z9AeJs8aaogXI/view", 0], ["Slides", "Db Lec [6].pdf", "https://drive.google.com/file/d/1lVvn-KW5KNFuZxHSEPp72SD7ptFcg86G/view", 0], ["Slides", "Db Lec [7].pdf", "https://drive.google.com/file/d/1hYTC0bEGbdhQSOzVEJtyx49xYO0OS8Pq/view", 0], ["Slides", "Db Lec [ 8 ]", "https://drive.google.com/file/d/1INsRHpMiC_6cxlNEYt_8338VfVwRNDBb/view", 0], ["Slides", "Functional Dependencies and Normalization.pdf", "https://drive.google.com/file/d/1IdWIn4vtxv1Gg3j3Bmxpg-9SLB6KA9-1/view", 0], ["Slides", "SQL_Window_Functions_Practice.pdf", "https://drive.google.com/file/d/1Kms-xiWkheRufu5KODaiEmnerntOCdLR/view", 0], ["Slides", "Db Lec [9].pdf", "https://drive.google.com/file/d/1yW4d-6l_oxXoIbv0FvPTOjCo5iVqma6c/view", 0], ["Slides", "Db Lec [10].pdf", "https://drive.google.com/file/d/10mqXPAI4IhVNqrqIMDPXz9aemGfjtgx9/view", 0], ["Questions", "DB-1 300 - Questions .pdf", "https://drive.google.com/file/d/1NfqNCCJ5OBrry21o0vxuzMTeRNZOZWap/view", 0], ["Sections", "Database1_Sections Excercises.pdf", "https://drive.google.com/file/d/1ah2tv83P2jYFdKKGSad-MwioQbT23kXb/view", 0], ["Sections", "Db Section - 01.pdf", "https://drive.google.com/file/d/1sdd-yE3VC9Tm1zRlGbZjwm2WO3xSeNHe/view", 0], ["Sections", "Db Section - 02 .sql", "https://drive.google.com/file/d/1KWFjaVlJHce2LMS_Cm46r0O0MGHSjnoX/view", 0], ["Sections", "Db Section - 02.pdf", "https://drive.google.com/file/d/1WlEvTp2UOao6C9Oi83b0SEtJ5nAO3eRS/view", 0], ["Sections", "Section2_SQLQuery.sql", "https://drive.google.com/file/d/1kFZfywnJY7UD9f9sBVzj_oXqWm_7w-D6/view", 0], ["Sections", "Db Section - 03.pdf", "https://drive.google.com/file/d/18Sly4CXcQ7RKV-QnOdl4OVMnfomLGCxT/view", 0], ["Sections", "Db Section - 04 (code)", "https://drive.google.com/file/d/1DVFDkkOVFfw6k2m75d3IXUaSsCwteeZD/view", 0], ["Sections", "Db Section - 04 (pdf)", "https://drive.google.com/file/d/1CYgnRtKdx2GZN-DsCw7WwVjzZ3WNoVjz/view", 0], ["Sections", "Db Section 5.pdf", "https://drive.google.com/file/d/1R_tjJpexbprwHRZNtWLkxa8GcI3vQ6FT/view", 0], ["Sections", "DB1 Section 5.sql", "https://drive.google.com/file/d/1l8L7wkVVD9bqtDGAUKY0yLysqq7nABVy/view", 0], ["Sections", "DB1_section6.pdf", "https://drive.google.com/file/d/1koiB5izZyQHZejrufDPWIqWqz5Yx4nCc/view", 0], ["Sections", "DB1_Section6.sql", "https://drive.google.com/file/d/1HGGXwbgKIKYNUWuyXQal9a4CPrxgZD86/view", 0], ["Sections", "Tables_data.sql", "https://drive.google.com/file/d/1T9VVsxFaQ9tgK0I_DpAAsgQAfttnDv3z/view", 0], ["Sections", "Section - 7.pdf", "https://drive.google.com/file/d/1wGhSoP64PupOh9nQ8LjBilyC5ul9lr0S/view", 0], ["Sections", "Section - 7 (Eng. Assem)", "https://drive.google.com/file/d/1e9AJAMRZSIWOE8KZIk3_A4CVFFpk3Pw7/view", 0], ["Sections", "SqlQuerySchoolDDL (Eng. Assem)", "https://drive.google.com/file/d/1BvcTExqHP6V3RERD2RAwa6NdIE8veN2X/view", 0], ["Sections", "Section - 7 (Eng. Omar)", "https://drive.google.com/file/d/1jIe2UqE_aFNk347tC2Xmd4ZLcyVGPKsl/view", 0], ["Sections", "DB1_section8_ views.pdf", "https://drive.google.com/file/d/1uEe0QQFGH5OIaM9t95z_wxSVc6-Vk1ao/view", 0], ["Sections", "DB1_Section8 Views Sunday.sql (Eng Assem)", "https://drive.google.com/file/d/16vO4tk031zhqjMJcXzU__X1023pi8aLN/view", 0], ["Sections", "DB1_Section8 Views.sql (Eng Omar Sameh)", "https://drive.google.com/file/d/1YZ0Apr1hDPLnJz0vr9ukeJkw_sbpmFCy/view", 0]]}, {"name": "System Analysis", "items": [["Slides", "All Sa Slides.pdf", "https://drive.google.com/file/d/1O6J5iGY7KBVWfdpNbX3Y8uvmXSWc-rvd/view", 0], ["Slides", "Ch_1.pdf", "https://drive.google.com/file/d/1W3gEx_KfpwE4xe_eQ0hH8maqnl53oqGm/view", 0], ["Slides", "Ch_2.pdf", "https://drive.google.com/file/d/1WEUxC3hP_oCMbdBtW658yJCrS8Bhl29P/view", 0], ["Slides", "Ch_3.pdf", "https://drive.google.com/file/d/1ZBOCXiQiUR_GMgD2Nsmb3bWi0x_zzPc4/view", 0], ["Slides", "Ch_4.pdf", "https://drive.google.com/file/d/1-knAtuxQJDYNx1Vph44l1EheME7tec3t/view", 0], ["Slides", "Ch_5.pdf", "https://drive.google.com/file/d/19XXqYubTWRID7pxE9yzsOnt5x48mIMMT/view", 0], ["Slides", "Ch_6.pdf", "https://drive.google.com/file/d/1yIeWSqDRafFC0gc7FkSXwcBi1F1EFwbe/view", 0], ["Questions & Summaries", "CHAPTER 1.pdf", "https://drive.google.com/file/d/1Z8Liw41dMkeaYqS-54mHyLTYZ7KLtuKK/view", 0], ["Questions & Summaries", "CHAPTER 2.pdf", "https://drive.google.com/file/d/1qA3-dfmepFFKC1qv1lMmoNrcbWeHzfML/view", 0], ["Questions & Summaries", "CHAPTER 3 - 50 MCQ By Badr.pdf", "https://drive.google.com/file/d/19GUbSnLYPRerul5cYjfoHVAZIOThz7w_/view", 0], ["Questions & Summaries", "CHAPTER 4.pdf", "https://drive.google.com/file/d/1-eBQs3UbCnIpKXyH8eukgWCQ8oP2dX77/view", 0], ["Questions & Summaries", "CHAPTER 5.pdf", "https://drive.google.com/file/d/1MiSZ49ShaddMTPwm7RdvXDNR5ZTV8NDB/view", 0], ["Questions & Summaries", "CHAPTER 6.pdf", "https://drive.google.com/file/d/1PGowZeLh22Fh0IVroc7b6F61H8zdsZiT/view", 0], ["Questions & Summaries", "SA1_CH1_I9MM.pdf", "https://drive.google.com/file/d/1Bemf-YWWYa7aeJmhu4iLBsV2DUBGB2hB/view", 0], ["Questions & Summaries", "Sheet", "https://drive.google.com/file/d/1Do1Vhts24w4XvBQ1gfY1PE85DeQscvii/view", 0], ["Sections", "Section 1 .pdf", "https://drive.google.com/file/d/1RzJVbx_p2lDMSmSfmir8vb8Arsd-phCX/view", 0], ["Sections", "Section 2.pdf", "https://drive.google.com/file/d/1-R6Y8pBELE-lbNxoTraGjhSdg0zAqSqA/view", 0], ["Sections", "Section 3.pdf", "https://drive.google.com/file/d/1uRN_S5jErMFcTIBnO_gPNYH7G3kncHGm/view", 0], ["Sections", "Section 3.jpg", "https://drive.google.com/file/d/17SYtdG5gkByizZ6GWmjx0HWM2NfLvrFZ/view", 0], ["Sections", "Section 4.pdf", "https://drive.google.com/file/d/1UOZYQT5EBZz1UJWCofi-lT9bDwKzE9ET/view", 0], ["Sections", "Section 5.pdf", "https://drive.google.com/file/d/1ZvkClF1QosUNsQEZtt2zu3qO7KrZC1gb/view", 0], ["Sections", "Section 6.pdf", "https://drive.google.com/file/d/1b51FvUwwwW1DGmCuwPuKNQo8ToNXcmsj/view", 0]]}, {"name": "Logic Design", "items": [["Slides", "All Logic Design Slides.pdf", "https://drive.google.com/file/d/1z2DjzKh7BEu7UcWsYmZUYUjbIEEcXn_d/view", 0], ["Slides", "Lec_1.pdf", "https://drive.google.com/file/d/1OqTzHjejCdIZDF4y1NCNV7r4VaQNOpOa/view", 0], ["Slides", "Lec_2.pdf", "https://drive.google.com/file/d/1FVjsCR7RFz8qanFrvSNZZ9nkMSPiT1al/view", 0], ["Slides", "Lec_3.pdf", "https://drive.google.com/file/d/1dgPhxBt-pAta6nzLVatYL2D6LoahYRd1/view", 0], ["Slides", "Logic Desgin - Lec 4.pdf", "https://drive.google.com/file/d/1Fgp-C-khhLqLg2dOF_pktcRykXvCIOf8/view", 0], ["Slides", "Logic Desgin Lec - 5.pdf", "https://drive.google.com/file/d/1vgaKJuHkAcvqOTln2NGMxofBMfUPZrPY/view", 0], ["Slides", "Lec_6.pdf", "https://drive.google.com/file/d/1FplMvfHaJTUdIhRrl5qZ7KfsYd5vHgEH/view", 0], ["Slides", "Lec_7.pdf", "https://drive.google.com/file/d/1_DTuv_9meSU4AHMJ5r4NaqHP5dXO0uB5/view", 0], ["Slides", "Logic Design Lec 8.pdf", "https://drive.google.com/file/d/1ClXtWcE-_rtdqkBCW2imJWuUZVFii-lt/view", 0], ["Slides", "Lec_9.pdf", "https://drive.google.com/file/d/1aDvhb46VGAPV2fhgJCh5k3JXxKCyb_nw/view", 0], ["Sections", "Section1-LD", "https://drive.google.com/file/d/1_YdKtrfnwAbO8JKN4dSt8EUvSfKSGBWM/view", 0], ["Sheets", "Sheet_1.pdf", "https://drive.google.com/file/d/1AUQUkpbWr2UJdq6UsSUMmvQTtHT8XrH7/view", 0], ["Sheets", "Sheet_2.pdf", "https://drive.google.com/file/d/1-iFdPxOoTflmdK_tUzN4SeIzcjlnLNTT/view", 0], ["Sheets", "Sheet_3.pdf", "https://drive.google.com/file/d/1QjfNJz_BYYoYITZYYGCm56xNDgffWpev/view", 0], ["Sheets", "Sheet_4.pdf", "https://drive.google.com/file/d/1Bm0O-wCkHLxp2GzmOa4tvVyRYZKbOmij/view", 0], ["Sheets", "Sheet_5.pdf", "https://drive.google.com/file/d/1o4BWZuNzzglwN4Tk5s6lYS_L9DlTJUio/view", 0], ["Sheets", "Sheet_6.pdf", "https://drive.google.com/file/d/1HMQmCM2hZg5CcgPZa2TKSHOfYkl5KnA4/view", 0]]}];
function buildRealSubjects() {
  return REAL_SUBJECTS.map(function (rs) {
    return {
      id: uid(),
      name: rs.name,
      lectures: rs.items.map(function (it) {
        return {
          id: uid(), category: it[0], title: it[1], url: it[2],
          done: !!it[3], doneAt: null, note: '',
          priority: false, plannedDate: null, titleEdited: false,
          userAdded: false, removedFromSeed: false
        };
      })
    };
  });
}
var SUBJECT_ALIASES = {
  'CS111': 'CS',
  'Data Communication': 'DATA Communication',
  'Database 1': 'DataBase',
  'Systems Analysis': 'System Analysis',
  'Logic Design': 'Logic Design'
};
/* Replace approximate v1/v2 seed subjects with the real Drive files,
   keeping tasks, sessions and remapping their subject links by name. */
function migrateToReal(state) {
  if (state.realData) return state;
  var subjects = buildRealSubjects();
  var idByName = {};
  subjects.forEach(function (s) { idByName[s.name] = s.id; });
  var remap = {};
  (state.subjects || []).forEach(function (old) {
    var target = SUBJECT_ALIASES[old.name] || old.name;
    if (idByName[target]) remap[old.id] = idByName[target];
  });
  var tasks = (state.tasks || []).map(function (t) {
    return {
      id: t.id, title: t.title,
      subjectId: t.subjectId && remap[t.subjectId] ? remap[t.subjectId] : null,
      dueDate: t.dueDate, done: t.done
    };
  });
  var sessions = (state.sessions || []).filter(function (ses) {
    return !!remap[ses.subjectId];
  }).map(function (ses) {
    return { id: ses.id, subjectId: remap[ses.subjectId], day: ses.day, time: ses.time };
  });
  return {
    subjects: subjects, tasks: tasks, sessions: sessions, realData: true,
    seedVersion: SEED_VERSION, activityDays: state.activityDays || [],
    focusMinutes: state.focusMinutes || {}, pomoSubjectId: null, notifiedOn: ''
  };
}
function seed() {
  var subjects = buildRealSubjects();
  var idByName = {};
  subjects.forEach(function (s) { idByName[s.name] = s.id; });
  return {
    subjects: subjects,
    tasks: [
      { id: uid(), title: 'متابعة DB1 Phase 2 مع الليدر', subjectId: idByName['DataBase'], dueDate: isoPlus(2), done: false },
      { id: uid(), title: 'إكمال DFD النصف الثاني', subjectId: idByName['System Analysis'], dueDate: isoPlus(4), done: false },
      { id: uid(), title: 'إكمال CS محاضرة 9: Functions', subjectId: idByName['CS'], dueDate: isoPlus(1), done: false }
    ],
    sessions: [],
    realData: true,
    seedVersion: SEED_VERSION,
    activityDays: [],
    focusMinutes: {},
    pomoSubjectId: null,
    notifiedOn: ''
  };
}

/* ---------- App ---------- */
var state = loadState(seed());
var currentSubjectId = null;
var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
var DAY_ORDER = [6, 0, 1, 2, 3, 4, 5]; /* Saturday first */

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function todayISO() { return dateKey(new Date()); }
function recordActivity() {
  var key = todayISO();
  if (state.activityDays.indexOf(key) === -1) state.activityDays.push(key);
}
function subjectById(id) {
  for (var i = 0; i < state.subjects.length; i++) if (state.subjects[i].id === id) return state.subjects[i];
  return null;
}
function dueLabel(task) {
  var today = todayISO();
  if (!task.dueDate) return { text: 'بدون تاريخ', cls: '' };
  if (task.done) return { text: task.dueDate, cls: '' };
  if (isOverdue(task, today)) return { text: 'متأخرة · ' + task.dueDate, cls: 'overdue' };
  if (task.dueDate === today) return { text: 'النهاردة', cls: 'today' };
  if (task.dueDate === isoPlus(1)) return { text: 'بكرة', cls: 'today' };
  return { text: task.dueDate, cls: '' };
}
var CATEGORY_AR = {
  'Lectures Slides': 'المحاضرات',
  'Slides': 'المحاضرات',
  'Lecs': 'المحاضرات',
  'Sections': 'السكاشن',
  'Sheets': 'الشيتات',
  'Questions': 'الأسئلة',
  'Questions & Summaries': 'أسئلة وملخصات',
  '': 'عناصر أخرى'
};
function categoryLabel(cat) { return CATEGORY_AR[cat] || cat; }
var collapsedCats = {}; /* key: subjectId|category -> true/false explicit toggle */
var EXT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"/></svg>';
var CHEV_SVG = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
var CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M4 12.5 9.5 18 20 6.5"/></svg>';
var EDIT_SVG = '<svg viewBox="0 0 24 24"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>';
var FLAG_SVG = '<svg viewBox="0 0 24 24"><path d="M5 21V4"/><path d="M5 4h13l-2.5 4L18 12H5"/></svg>';
var CAL_SVG = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>';
var STREAK_SVG = '<svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5z"/><path d="m9 10 2 2 4-4"/></svg>';

function subjectCardHTML(s) {
  var p = progressOf(s);
  var next = nextLecture(s);
  var nextLine = next
    ? 'التالي: <b>' + esc(next.title) + '</b>'
    : 'اكتملت كل العناصر';
  return '<button class="card subject-card" data-open-subject="' + s.id + '">' +
    '<div class="subject-head"><span class="subject-name">' + esc(s.name) + '</span>' +
    '<span class="pct">' + p.percent + '%</span></div>' +
    '<div class="meta">' + p.done + ' من ' + p.total + ' ملف</div>' +
    '<div class="bar" role="progressbar" aria-label="تقدم ' + esc(s.name) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p.percent + '"><div style="width:' + p.percent + '%"></div></div>' +
    '<div class="next-line">' + nextLine + '</div></button>';
}
function taskRowHTML(t) {
  var label = dueLabel(t);
  var subj = t.subjectId ? subjectById(t.subjectId) : null;
  return '<div class="row' + (t.done ? ' done' : '') + '">' +
    '<button class="check' + (t.done ? ' on' : '') + '" data-toggle-task="' + t.id + '" aria-label="تعليم كمهمة منجزة">' + CHECK_SVG + '</button>' +
    '<div class="grow"><div class="title">' + esc(t.title) + '</div>' +
    (subj ? '<div class="meta">' + esc(subj.name) + '</div>' : '') + '</div>' +
    '<span class="tag ' + label.cls + '">' + esc(label.text) + '</span>' +
    '<button class="edit" data-edit-task="' + t.id + '" aria-label="تعديل المهمة">' + EDIT_SVG + '</button>' +
    '<button class="del" data-delete-task="' + t.id + '" aria-label="حذف المهمة">×</button></div>';
}
function sessionRowHTML(ses) {
  var subj = subjectById(ses.subjectId);
  return '<div class="row">' +
    '<div class="grow"><div class="title">' + esc(subj ? subj.name : 'مادة محذوفة') + '</div></div>' +
    '<span class="tag session-time">' + esc(ses.time) + '</span>' +
    '<button class="edit" data-edit-session="' + ses.id + '" aria-label="تعديل الحصة">' + EDIT_SVG + '</button>' +
    '<button class="del" data-delete-session="' + ses.id + '" aria-label="حذف الحصة">×</button></div>';
}
function sessionsForDay(day) {
  return state.sessions
    .filter(function (s) { return s.day === day; })
    .sort(function (a, b) { return a.time < b.time ? -1 : a.time > b.time ? 1 : 0; });
}
function subjectOptionsHTML(selectedId, includeNone) {
  var html = includeNone ? '<option value="">من غير مادة</option>' : '';
  html += state.subjects.map(function (s) {
    return '<option value="' + s.id + '"' + (s.id === selectedId ? ' selected' : '') + '>' + esc(s.name) + '</option>';
  }).join('');
  return html;
}
function dayOptionsHTML(selectedDay) {
  return DAY_ORDER.map(function (d) {
    return '<option value="' + d + '"' + (d === selectedDay ? ' selected' : '') + '>' + DAYS[d] + '</option>';
  }).join('');
}

function render() {
  saveState(state);
  var overall = overallProgress(state);
  var weekCount = lecturesDoneThisWeek(state, new Date());
  document.getElementById('overallPct').textContent = overall.percent + '%';
  document.getElementById('overallMeta').textContent = overall.done + ' من ' + overall.total + ' ملف منجز';
  document.getElementById('weekMeta').textContent = 'أنجزت ' + weekCount + ' عنصر هذا الأسبوع';
  document.getElementById('overallBar').style.width = overall.percent + '%';
  var streak = computeStreak(state.activityDays, todayISO());
  document.getElementById('streakLine').innerHTML = STREAK_SVG +
    '<span>سلسلة المذاكرة: <b>' + streak.current + ' يوم</b> · الأفضل: ' + streak.best + ' يوم</span>';
  renderReminders();
  renderTodayPlan();
  renderPriority();

  var focus = [];
  state.subjects.forEach(function (s) {
    var n = nextLecture(s);
    if (n) focus.push({ subject: s, lecture: n });
  });
  document.getElementById('focusCard').innerHTML = focus.length
    ? focus.slice(0, 3).map(function (f) {
        return '<div class="focus-item"><div class="meta">' + esc(f.subject.name) + '</div>' +
          '<div>' + esc(f.lecture.title) + '</div></div>';
      }).join('')
    : '<div class="empty">كل العناصر منجزة. أحسنت.</div>';

  var todaySessions = sessionsForDay(new Date().getDay());
  document.getElementById('todaySessions').innerHTML = todaySessions.length
    ? todaySessions.map(sessionRowHTML).join('')
    : '<div class="empty">لا توجد حصص النهاردة. أضف حصصك من تبويب الجدول.</div>';

  var upcoming = sortedTasks(state.tasks).filter(function (t) { return !t.done; }).slice(0, 3);
  document.getElementById('homeTasks').innerHTML = upcoming.length
    ? upcoming.map(taskRowHTML).join('')
    : '<div class="empty">لا توجد مهام قادمة.</div>';

  var cards = state.subjects.map(subjectCardHTML).join('');
  document.getElementById('homeSubjects').innerHTML = cards || '<div class="empty">لا توجد مواد بعد.</div>';
  document.getElementById('subjectsList').innerHTML = cards || '<div class="empty">لا توجد مواد بعد. أضف أول مادة من الأسفل.</div>';

  var all = sortedTasks(state.tasks);
  document.getElementById('tasksList').innerHTML = all.length
    ? all.map(taskRowHTML).join('')
    : '<div class="empty">لا توجد مهام بعد. أضف أول مهمة من الأسفل.</div>';

  var sel = document.getElementById('newTaskSubject');
  var prev = sel.value;
  sel.innerHTML = subjectOptionsHTML(prev, true);
  sel.value = prev;

  renderSchedule();
  renderStats();
  if (document.getElementById('pomoSubject')) renderPomoSubject();
  renderSearch();
  if (currentSubjectId) renderSubject();
}
function renderReminders() {
  var r = reminderTasks(state.tasks, todayISO());
  var card = document.getElementById('remindersCard');
  var total = r.overdue.length + r.today.length + r.tomorrow.length;
  if (!total) { card.classList.add('hidden'); card.innerHTML = ''; return; }
  var lines = [];
  if (r.overdue.length) lines.push(r.overdue.length + ' مهمة متأخرة');
  if (r.today.length) lines.push(r.today.length + ' مهمة مستحقة النهاردة');
  if (r.tomorrow.length) lines.push(r.tomorrow.length + ' مهمة بكرة');
  card.innerHTML = '<div class="banner-title">تذكير بالمهام</div>' +
    '<div class="meta">' + lines.join(' · ') + '</div>' +
    sortedTasks(r.overdue.concat(r.today, r.tomorrow)).slice(0, 3).map(taskRowHTML).join('');
  card.classList.remove('hidden');
}
function renderTodayPlan() {
  var plan = planItems(state, todayISO());
  var yesterday = planItems(state, addDaysKey(todayISO(), -1));
  var carry = yesterday.items.filter(function (x) { return !x.lecture.done; });
  var pct = plan.total ? Math.round(plan.done / plan.total * 100) : 0;
  var html = '<div class="plan-head"><span class="meta">' +
    (plan.total ? plan.done + ' من ' + plan.total + ' خلصوا' : 'لسه مخترتش حاجة لليوم') +
    '</span>' + (plan.total ? '<span class="pct">' + pct + '%</span>' : '') + '</div>';
  if (plan.total) {
    html += '<div class="bar" role="progressbar" aria-label="تقدم خطة النهاردة" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><div style="width:' + pct + '%"></div></div>';
    html += plan.items.map(function (x) {
      return lectureRowHTML(x.lecture, false, x.subject);
    }).join('');
  } else {
    html += '<div class="empty">افتح أي مادة واضغط أيقونة التقويم جنب الملفات اللي ناوي تخلصها النهاردة، وهتتجمع هنا.</div>';
  }
  if (carry.length) {
    html += '<div class="actions"><button class="btn" id="carryPlanBtn">ترحيل ' +
      carry.length + ' عنصر متبقي من امبارح لليوم</button></div>';
  }
  document.getElementById('todayPlanCard').innerHTML = html;
  var btn = document.getElementById('carryPlanBtn');
  if (btn) btn.addEventListener('click', function () {
    carry.forEach(function (x) { x.lecture.plannedDate = todayISO(); });
    render();
  });
}
function renderPriority() {
  var items = priorityItems(state);
  document.getElementById('priorityCard').innerHTML = items.length
    ? items.slice(0, 10).map(function (x) {
        return lectureRowHTML(x.lecture, false, x.subject);
      }).join('') +
      (items.length > 10 ? '<div class="meta">و' + (items.length - 10) + ' عنصر مهم تاني في المواد.</div>' : '')
    : '<div class="empty">علّم على أي ملف بأيقونة العلم عشان يظهر هنا كمهم أو جاي في الامتحان.</div>';
}
function lectureRowHTML(l, isNext, subject) {
  var sid = subject ? subject.id : currentSubjectId;
  var titleHTML = l.url
    ? '<a class="file-link" href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer" aria-label="يفتح في Google Drive: ' + esc(l.title) + '">' + esc(l.title) + EXT_SVG + '</a>'
    : esc(l.title);
  var inPlan = l.plannedDate === todayISO();
  return '<div class="row' + (l.done ? ' done' : '') + '">' +
    '<button class="check' + (l.done ? ' on' : '') + '" data-toggle-lecture="' + l.id + '" data-subject-id="' + sid + '" aria-label="تعليم كعنصر منجز">' + CHECK_SVG + '</button>' +
    '<div class="grow"><div class="title">' + titleHTML + '</div>' +
    (subject ? '<div class="meta">' + esc(subject.name) + (l.category ? ' · ' + esc(categoryLabel(l.category)) : '') + '</div>' : '') +
    (l.note ? '<div class="note">' + esc(l.note) + '</div>' : '') + '</div>' +
    (l.priority ? '<span class="tag important">مهم</span>' : '') +
    (isNext ? '<span class="tag">الحالية</span>' : '') +
    '<button class="mini-btn flag' + (l.priority ? ' on' : '') + '" data-toggle-priority="' + l.id + '" data-subject-id="' + sid + '" aria-pressed="' + !!l.priority + '" aria-label="تعليم كمهم: ' + esc(l.title) + '">' + FLAG_SVG + '</button>' +
    '<button class="mini-btn today-btn' + (inPlan ? ' on' : '') + '" data-toggle-plan="' + l.id + '" data-subject-id="' + sid + '" aria-pressed="' + inPlan + '" aria-label="إضافة لخطة النهاردة: ' + esc(l.title) + '">' + CAL_SVG + '</button>' +
    '<button class="edit" data-edit-lecture="' + l.id + '" data-subject-id="' + sid + '" aria-label="تعديل: ' + esc(l.title) + '">' + EDIT_SVG + '</button>' +
    '<button class="del" data-delete-lecture="' + l.id + '" data-subject-id="' + sid + '" aria-label="حذف: ' + esc(l.title) + '">×</button></div>';
}
function renderSubject() {
  var s = subjectById(currentSubjectId);
  if (!s) { showView('subjects'); return; }
  var p = progressOf(s);
  var next = nextLecture(s);
  document.getElementById('subjectTitle').textContent = s.name;
  document.getElementById('subjectMeta').textContent = p.done + ' من ' + p.total + ' ملف';
  document.getElementById('subjectPct').textContent = p.percent + '%';
  document.getElementById('subjectBar').style.width = p.percent + '%';
  var groups = groupByCategory(s.lectures);
  document.getElementById('lecturesList').innerHTML = s.lectures.length
    ? groups.map(function (g, gi) {
        var key = s.id + '|' + g.category;
        var collapsed = key in collapsedCats
          ? collapsedCats[key]
          : (g.total > 0 && g.done === g.total);
        var bodyId = 'cat-' + s.id + '-' + gi;
        return '<button class="cat-head" data-toggle-cat="' + esc(g.category) + '" aria-expanded="' + (!collapsed) + '" aria-controls="' + bodyId + '">' +
          '<span class="cat-name">' + esc(categoryLabel(g.category)) + '</span>' +
          (g.category && CATEGORY_AR[g.category] ? '<span class="cat-en">' + esc(g.category) + '</span>' : '') +
          '<span class="cat-count">' + g.done + ' / ' + g.total + '</span>' + CHEV_SVG +
          '</button>' +
          '<div class="cat-body' + (collapsed ? ' hidden' : '') + '" id="' + bodyId + '">' +
          g.items.slice().sort(function (a, b) {
            return (b.priority ? 1 : 0) - (a.priority ? 1 : 0);
          }).map(function (l) { return lectureRowHTML(l, next && l.id === next.id); }).join('') +
          '</div>';
      }).join('')
    : '<div class="empty">لا توجد عناصر بعد. أضف أول عنصر من الأسفل.</div>';
  var catSel = document.getElementById('newLectureCategory');
  var prevCat = catSel.value;
  var cats = groups.map(function (g) { return g.category; });
  if (cats.indexOf('') === -1) cats.push('');
  catSel.innerHTML = cats.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(categoryLabel(c)) + (c ? ' · ' + esc(c) : '') + '</option>';
  }).join('');
  if (cats.indexOf(prevCat) !== -1) catSel.value = prevCat;
}
function renderSchedule() {
  var today = new Date().getDay();
  document.getElementById('scheduleList').innerHTML = DAY_ORDER.map(function (d) {
    var sessions = sessionsForDay(d);
    return '<div class="card day-card' + (d === today ? ' today' : '') + '">' +
      '<div class="day-head"><span class="day-name">' + DAYS[d] + '</span>' +
      (d === today ? '<span class="tag">اليوم</span>' : '') + '</div>' +
      (sessions.length
        ? sessions.map(sessionRowHTML).join('')
        : '<div class="empty">لا توجد حصص</div>') +
      '</div>';
  }).join('');
  var subjSel = document.getElementById('newSessionSubject');
  var prevSubj = subjSel.value;
  subjSel.innerHTML = state.subjects.length
    ? subjectOptionsHTML(prevSubj, false)
    : '<option value="">أضف مادة أولاً</option>';
  if (prevSubj) subjSel.value = prevSubj;
  var daySel = document.getElementById('newSessionDay');
  var prevDay = daySel.value;
  daySel.innerHTML = dayOptionsHTML(prevDay === '' ? today : Number(prevDay));
}
function fmtMinutes(mins) {
  mins = Math.round(mins || 0);
  if (mins < 60) return mins + ' دقيقة';
  var h = Math.floor(mins / 60), m = mins % 60;
  return h + ' ساعة' + (m ? ' و' + m + ' دقيقة' : '');
}
function renderStats() {
  var overall = overallProgress(state);
  var streak = computeStreak(state.activityDays, todayISO());
  var focusTotal = 0;
  Object.keys(state.focusMinutes).forEach(function (k) { focusTotal += state.focusMinutes[k] || 0; });
  var focusRows = state.subjects.map(function (s) {
    return { name: s.name, mins: state.focusMinutes[s.id] || 0 };
  });
  if (state.focusMinutes.general) focusRows.push({ name: 'عام (من غير مادة)', mins: state.focusMinutes.general });
  var maxMins = focusRows.reduce(function (a, r) { return Math.max(a, r.mins); }, 0);
  document.getElementById('statsFocus').innerHTML =
    '<div class="stat-nums">' +
    '<div class="stat-num"><div class="n">' + streak.current + '</div><div class="meta">أيام متتالية (الأفضل ' + streak.best + ')</div></div>' +
    '<div class="stat-num"><div class="n">' + fmtMinutes(focusTotal) + '</div><div class="meta">إجمالي وقت التركيز</div></div>' +
    '</div>' +
    (maxMins ? focusRows.filter(function (r) { return r.mins > 0; }).map(function (r) {
      var pct = Math.round(r.mins / maxMins * 100);
      return '<div class="stat-row"><div class="subject-head"><span>' + esc(r.name) + '</span>' +
        '<span class="pct">' + fmtMinutes(r.mins) + '</span></div>' +
        '<div class="bar"><div style="width:' + pct + '%"></div></div></div>';
    }).join('') : '<div class="empty">ابدأ جلسة بومودورو واختار المادة، ووقت تركيزك هيتسجل هنا.</div>');
  document.getElementById('statOverall').textContent = overall.percent + '%';
  document.getElementById('statWeek').textContent = lecturesDoneThisWeek(state, new Date());
  document.getElementById('statTasks').textContent =
    state.tasks.filter(function (t) { return t.done; }).length;
  document.getElementById('statsSubjects').innerHTML = state.subjects.length
    ? state.subjects.map(function (s) {
        var p = progressOf(s);
        return '<div class="stat-row">' +
          '<div class="subject-head"><span>' + esc(s.name) + '</span>' +
          '<span class="pct">' + p.percent + '%</span></div>' +
          '<div class="meta">' + p.done + ' من ' + p.total + ' ملف</div>' +
          '<div class="bar" role="progressbar" aria-label="تقدم ' + esc(s.name) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p.percent + '"><div style="width:' + p.percent + '%"></div></div></div>';
      }).join('')
    : '<div class="empty">لا توجد مواد بعد.</div>';
}
function renderSearch() {
  var input = document.getElementById('searchInput');
  var box = document.getElementById('searchResults');
  var q = input.value.trim();
  if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  var r = searchAll(state, q);
  var html = '';
  if (r.subjects.length) {
    html += '<div class="search-group">مواد</div>' + r.subjects.slice(0, 20).map(function (s) {
      return '<button class="search-item" data-open-subject="' + s.id + '">' + esc(s.name) + '</button>';
    }).join('');
  }
  if (r.lectures.length) {
    html += '<div class="search-group">ملفات</div>' + r.lectures.slice(0, 20).map(function (x) {
      return '<button class="search-item" data-open-subject="' + x.subject.id + '">' +
        esc(x.lecture.title) + ' <span class="meta">· ' + esc(x.subject.name) +
        (x.lecture.category ? ' · ' + esc(categoryLabel(x.lecture.category)) : '') + '</span>' +
        (x.lecture.priority ? ' <span class="tag important">مهم</span>' : '') +
        (x.lecture.plannedDate === todayISO() ? ' <span class="tag planned">خطة النهاردة</span>' : '') +
        '</button>';
    }).join('');
  }
  if (r.tasks.length) {
    html += '<div class="search-group">مهام</div>' + r.tasks.slice(0, 20).map(function (t) {
      return '<button class="search-item" data-goto-tasks="1">' + esc(t.title) + '</button>';
    }).join('');
  }
  box.innerHTML = html || '<div class="empty">لا توجد نتائج لـ «' + esc(q) + '».</div>';
  box.classList.remove('hidden');
}
function showView(name) {
  ['home', 'subjects', 'subject', 'tasks', 'schedule', 'more'].forEach(function (v) {
    document.getElementById('view-' + v).classList.toggle('hidden', v !== name);
  });
  var navName = name === 'subject' ? 'subjects' : name;
  document.querySelectorAll('nav button').forEach(function (b) {
    var isActive = b.getAttribute('data-nav') === navName;
    b.classList.toggle('active', isActive);
    if (isActive) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
}

/* ---------- Modal ---------- */
var modalCallback = null;
function openModal(title, bodyHTML, okLabel, onOk) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = bodyHTML;
  document.getElementById('modalOk').textContent = okLabel;
  modalCallback = onOk;
  document.getElementById('modalBg').classList.remove('hidden');
  var input = document.querySelector('#modalBody input, #modalBody textarea');
  if (input) { input.focus(); if (input.select) input.select(); }
}
function closeModal() {
  document.getElementById('modalBg').classList.add('hidden');
  modalCallback = null;
}
document.getElementById('modalCancel').addEventListener('click', closeModal);
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeModal();
});
document.getElementById('modalBg').addEventListener('click', function (e) {
  if (e.target === this) closeModal();
});
document.getElementById('modalOk').addEventListener('click', function () {
  var cb = modalCallback;
  closeModal();
  if (cb) cb();
});

/* ---------- Events ---------- */
document.addEventListener('click', function (e) {
  var nav = e.target.closest('[data-nav]');
  if (nav) { currentSubjectId = null; showView(nav.getAttribute('data-nav')); return; }
  if (e.target.closest('[data-goto-tasks]')) { showView('tasks'); return; }
  var open = e.target.closest('[data-open-subject]');
  if (open) {
    currentSubjectId = open.getAttribute('data-open-subject');
    renderSubject(); showView('subject'); return;
  }
  var tc = e.target.closest('[data-toggle-cat]');
  if (tc && currentSubjectId) {
    var key = currentSubjectId + '|' + tc.getAttribute('data-toggle-cat');
    var expanded = tc.getAttribute('aria-expanded') === 'true';
    collapsedCats[key] = expanded; /* was expanded -> now collapsed */
    renderSubject(); return;
  }
  var tl = e.target.closest('[data-toggle-lecture]');
  if (tl) {
    var s = subjectById(tl.getAttribute('data-subject-id') || currentSubjectId);
    if (s) s.lectures.forEach(function (l) {
      if (l.id === tl.getAttribute('data-toggle-lecture')) {
        var wasDoneAt = l.doneAt;
        l.done = !l.done;
        l.doneAt = l.done ? new Date().toISOString() : null;
        if (l.done) recordActivity();
        else if (wasDoneAt) {
          var day = dateKey(new Date(wasDoneAt));
          var stillActive = state.subjects.some(function (sj) {
            return (sj.lectures || []).some(function (x) {
              return x.done && x.doneAt && dateKey(new Date(x.doneAt)) === day;
            });
          });
          if (!stillActive) state.activityDays = state.activityDays.filter(function (x) { return x !== day; });
        }
      }
    });
    render(); return;
  }
  var tp = e.target.closest('[data-toggle-priority]');
  if (tp) {
    var sp = subjectById(tp.getAttribute('data-subject-id') || currentSubjectId);
    if (sp) sp.lectures.forEach(function (l) {
      if (l.id === tp.getAttribute('data-toggle-priority')) l.priority = !l.priority;
    });
    render(); return;
  }
  var tpl = e.target.closest('[data-toggle-plan]');
  if (tpl) {
    var spl = subjectById(tpl.getAttribute('data-subject-id') || currentSubjectId);
    if (spl) spl.lectures.forEach(function (l) {
      if (l.id === tpl.getAttribute('data-toggle-plan')) {
        l.plannedDate = l.plannedDate === todayISO() ? null : todayISO();
      }
    });
    render(); return;
  }
  var el = e.target.closest('[data-edit-lecture]');
  if (el) {
    var s3 = subjectById(el.getAttribute('data-subject-id') || currentSubjectId);
    if (!s3) return;
    var lec = null;
    s3.lectures.forEach(function (l) { if (l.id === el.getAttribute('data-edit-lecture')) lec = l; });
    if (!lec) return;
    openModal('تعديل العنصر',
      '<div class="fields">' +
      '<label>العنوان<input type="text" id="editLectureTitle" value="' + esc(lec.title) + '"></label>' +
      '<label>القسم<input type="text" id="editLectureCategory" value="' + esc(lec.category || '') + '" placeholder="Lectures / Sections / Sheets"></label>' +
      '<label>رابط الملف<input type="text" id="editLectureUrl" value="' + esc(lec.url || '') + '" dir="ltr" style="text-align:left;"></label>' +
      '<label>ملاحظة<textarea id="editLectureNote" placeholder="ملاحظة قصيرة عن العنصر">' + esc(lec.note || '') + '</textarea></label>' +
      '</div>',
      'حفظ',
      function () {
        var title = document.getElementById('editLectureTitle').value.trim();
        if (title && title !== lec.title) { lec.title = title; lec.titleEdited = true; }
        lec.category = document.getElementById('editLectureCategory').value.trim();
        lec.url = document.getElementById('editLectureUrl').value.trim();
        lec.note = document.getElementById('editLectureNote').value.trim();
        render();
      });
    return;
  }
  var dl = e.target.closest('[data-delete-lecture]');
  if (dl) {
    var s2 = subjectById(dl.getAttribute('data-subject-id') || currentSubjectId);
    if (!s2) return;
    s2.lectures = s2.lectures.filter(function (l) { return l.id !== dl.getAttribute('data-delete-lecture'); });
    render(); return;
  }
  var tt = e.target.closest('[data-toggle-task]');
  if (tt) {
    state.tasks.forEach(function (t) { if (t.id === tt.getAttribute('data-toggle-task')) t.done = !t.done; });
    render(); return;
  }
  var et = e.target.closest('[data-edit-task]');
  if (et) {
    var task = null;
    state.tasks.forEach(function (t) { if (t.id === et.getAttribute('data-edit-task')) task = t; });
    if (!task) return;
    openModal('تعديل المهمة',
      '<div class="fields">' +
      '<label>العنوان<input type="text" id="editTaskTitle" value="' + esc(task.title) + '"></label>' +
      '<label>التاريخ<input type="date" id="editTaskDate" value="' + esc(task.dueDate || '') + '"></label>' +
      '<label>المادة<select id="editTaskSubject">' + subjectOptionsHTML(task.subjectId, true) + '</select></label>' +
      '</div>',
      'حفظ',
      function () {
        var title = document.getElementById('editTaskTitle').value.trim();
        if (title) task.title = title;
        task.dueDate = document.getElementById('editTaskDate').value || '';
        task.subjectId = document.getElementById('editTaskSubject').value || null;
        render();
      });
    return;
  }
  var dt = e.target.closest('[data-delete-task]');
  if (dt) {
    state.tasks = state.tasks.filter(function (t) { return t.id !== dt.getAttribute('data-delete-task'); });
    render(); return;
  }
  var es = e.target.closest('[data-edit-session]');
  if (es) {
    var ses = null;
    state.sessions.forEach(function (x) { if (x.id === es.getAttribute('data-edit-session')) ses = x; });
    if (!ses) return;
    openModal('تعديل الحصة',
      '<div class="fields">' +
      '<label>المادة<select id="editSessionSubject">' + subjectOptionsHTML(ses.subjectId, false) + '</select></label>' +
      '<label>اليوم<select id="editSessionDay">' + dayOptionsHTML(ses.day) + '</select></label>' +
      '<label>الوقت<input type="time" id="editSessionTime" value="' + esc(ses.time) + '"></label>' +
      '</div>',
      'حفظ',
      function () {
        var subjId = document.getElementById('editSessionSubject').value;
        var time = document.getElementById('editSessionTime').value;
        if (subjId) ses.subjectId = subjId;
        ses.day = Number(document.getElementById('editSessionDay').value);
        if (time) ses.time = time;
        render();
      });
    return;
  }
  var ds = e.target.closest('[data-delete-session]');
  if (ds) {
    state.sessions = state.sessions.filter(function (x) { return x.id !== ds.getAttribute('data-delete-session'); });
    render(); return;
  }
});
document.getElementById('backToSubjects').addEventListener('click', function () {
  currentSubjectId = null; showView('subjects');
});
document.getElementById('searchInput').addEventListener('input', renderSearch);
document.getElementById('addSubjectForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var input = document.getElementById('newSubjectName');
  var name = input.value.trim();
  if (!name) return;
  state.subjects.push({ id: uid(), name: name, lectures: [] });
  input.value = ''; render();
});
document.getElementById('addLectureForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var input = document.getElementById('newLectureTitle');
  var title = input.value.trim();
  if (!title || !currentSubjectId) return;
  var urlInput = document.getElementById('newLectureUrl');
  subjectById(currentSubjectId).lectures.push({
    id: uid(), title: title, done: false, doneAt: null, note: '',
    category: document.getElementById('newLectureCategory').value || '',
    url: urlInput.value.trim(),
    priority: false, plannedDate: null, titleEdited: false,
    userAdded: true, removedFromSeed: false
  });
  input.value = ''; urlInput.value = ''; render();
});
document.getElementById('addTaskForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var titleInput = document.getElementById('newTaskTitle');
  var dateInput = document.getElementById('newTaskDate');
  var title = titleInput.value.trim();
  if (!title) return;
  state.tasks.push({
    id: uid(), title: title,
    subjectId: document.getElementById('newTaskSubject').value || null,
    dueDate: dateInput.value || todayISO(), done: false
  });
  titleInput.value = ''; render();
});
document.getElementById('addSessionForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var subjId = document.getElementById('newSessionSubject').value;
  var time = document.getElementById('newSessionTime').value;
  if (!subjId || !time) return;
  state.sessions.push({
    id: uid(), subjectId: subjId,
    day: Number(document.getElementById('newSessionDay').value),
    time: time
  });
  render();
});
document.getElementById('renameSubject').addEventListener('click', function () {
  var s = subjectById(currentSubjectId);
  if (!s) return;
  openModal('تعديل اسم المادة',
    '<input type="text" id="renameInput" value="' + esc(s.name) + '">',
    'حفظ',
    function () {
      var name = document.getElementById('renameInput').value.trim();
      if (name) { s.name = name; render(); }
    });
});
document.getElementById('deleteSubject').addEventListener('click', function () {
  var s = subjectById(currentSubjectId);
  if (!s) return;
  openModal('حذف المادة',
    '<p>حذف مادة <b>' + esc(s.name) + '</b> وكل ملفاتها وحصصها؟ لا يمكن التراجع.</p>',
    'حذف',
    function () {
      state.subjects = state.subjects.filter(function (x) { return x.id !== s.id; });
      state.tasks.forEach(function (t) { if (t.subjectId === s.id) t.subjectId = null; });
      state.sessions = state.sessions.filter(function (x) { return x.subjectId !== s.id; });
      delete state.focusMinutes[s.id];
      if (state.pomoSubjectId === s.id) state.pomoSubjectId = null;
      currentSubjectId = null; render(); showView('subjects');
    });
});

/* ---------- Export / Import ---------- */
document.getElementById('exportBtn').addEventListener('click', function () {
  var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'mozakarti-data.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
});
document.getElementById('importBtn').addEventListener('click', function () {
  document.getElementById('importFile').click();
});
document.getElementById('importFile').addEventListener('change', function () {
  var file = this.files && this.files[0];
  this.value = '';
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () {
    var parsed = null;
    try { parsed = JSON.parse(String(reader.result)); } catch (e) { parsed = null; }
    var normalized = parsed ? validateImport(parsed) : null;
    if (normalized) normalized = mergeSeedUpdate(migrateToReal(normalized));
    if (!normalized) {
      openModal('ملف غير صالح',
        '<p>الملف ده مش ملف بيانات مذاكرتي صالح، فمتغيرش أي حاجة في بياناتك الحالية.</p>',
        'تمام', function () {});
      return;
    }
    openModal('استيراد البيانات',
      '<p>الاستيراد هيستبدل بياناتك الحالية كلها ببيانات الملف (' +
      normalized.subjects.length + ' مادة، ' + normalized.tasks.length + ' مهمة، ' +
      normalized.sessions.length + ' حصة). متأكد؟</p>',
      'استيراد',
      function () {
        state = normalized;
        currentSubjectId = null;
        render();
        showView('home');
      });
  };
  reader.readAsText(file);
});

/* ---------- Pomodoro UI ---------- */
var audioCtx = null;
function beep() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    [0, 0.35, 0.7].forEach(function (offset) {
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.15, audioCtx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + offset + 0.3);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(audioCtx.currentTime + offset);
      osc.stop(audioCtx.currentTime + offset + 0.32);
    });
  } catch (e) { /* visual signal still fires */ }
  try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) {}
}
function fmtClock(seconds) {
  var m = Math.floor(seconds / 60);
  var s = seconds % 60;
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}
/* Ring math + fullscreen controller
   (native exit only when actually fullscreen; webkit prefix; sync throws swallowed) */
function ringProgress(secondsLeft, totalSeconds, radius) {
  if (typeof secondsLeft !== 'number' || isNaN(secondsLeft)) secondsLeft = 0;
  if (typeof totalSeconds !== 'number' || totalSeconds <= 0) totalSeconds = 1;
  if (typeof radius !== 'number' || radius <= 0) radius = 1;
  secondsLeft = Math.max(0, Math.min(secondsLeft, totalSeconds));
  var circumference = 2 * Math.PI * radius;
  return {
    circumference: circumference,
    dashOffset: circumference * (1 - secondsLeft / totalSeconds)
  };
}
function createFullscreenView(element, onChange) {
  /* Defensive fullscreen (v4.1, mobile freeze fix):
     - The overlay is the product; native fullscreen is only an enhancement.
     - Native fullscreen is skipped entirely when unsupported, inside known
       in-app webviews, or after any previous failure (persisted flag).
     - fullscreenchange only closes the overlay if native fullscreen was
       actually confirmed active first (mobile webviews fire stray events).
     - A watchdog verifies the overlay is really visible; if not, it rolls
       back (overlay off, scroll unlocked) so the page can never freeze. */
  var active = false;
  var nativeConfirmed = false;
  var watchdogId = null;
  var FAIL_KEY = 'mozakarti-fs-native-failed';
  function nativeFailedBefore() {
    try {
      var v = localStorage.getItem(FAIL_KEY);
      if (!v) return false;
      var at = Number(v);
      if (!at || Date.now() - at > 30 * 86400000) { localStorage.removeItem(FAIL_KEY); return false; }
      return true;
    } catch (e) { return false; }
  }
  function rememberNativeFailure() {
    try { localStorage.setItem(FAIL_KEY, String(Date.now())); } catch (e) {}
  }
  function forgetNativeFailure() {
    try { localStorage.removeItem(FAIL_KEY); } catch (e) {}
  }
  function inAppWebview() {
    try {
      var ua = navigator.userAgent || '';
      return /WhatsApp|FBAN|FBAV|Instagram|Line\/|MicroMessenger|; wv\)/i.test(ua);
    } catch (e) { return false; }
  }
  function nativeRequest() {
    if (nativeFailedBefore() || inAppWebview()) return null;
    if (document.fullscreenEnabled === false &&
        document.webkitFullscreenEnabled === false) return null;
    var req = element.requestFullscreen || element.webkitRequestFullscreen;
    return typeof req === 'function' ? req : null;
  }
  function notify() {
    if (typeof onChange === 'function') {
      try { onChange(active); } catch (e) {}
    }
  }
  function showOverlay() {
    element.classList.add('fs-open');
    element.style.display = 'flex';
    element.style.visibility = 'visible';
    element.style.opacity = '1';
    element.style.pointerEvents = 'auto';
    document.body.classList.add('fs-lock');
  }
  function hideOverlay() {
    element.classList.remove('fs-open');
    element.style.display = 'none';
    document.body.classList.remove('fs-lock');
  }
  function overlayVisible() {
    try {
      var cs = window.getComputedStyle(element);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' ||
          parseFloat(cs.opacity) === 0) return false;
      var r = element.getBoundingClientRect();
      return r.width >= window.innerWidth * 0.8 &&
             r.height >= window.innerHeight * 0.8;
    } catch (e) { return false; }
  }
  function armWatchdog() {
    if (watchdogId) clearTimeout(watchdogId);
    watchdogId = setTimeout(function () {
      watchdogId = null;
      if (active && !overlayVisible()) {
        /* Self-heal: never leave a locked page with no visible timer. */
        active = false;
        nativeConfirmed = false;
        hideOverlay();
        notify();
      }
    }, 400);
  }
  function enter() {
    if (active) return;
    active = true;
    nativeConfirmed = false;
    try { showOverlay(); } catch (e) {
      active = false;
      try { hideOverlay(); } catch (e2) {}
      notify();
      return;
    }
    notify();
    armWatchdog();
    var req = null;
    try { req = nativeRequest(); } catch (e) { req = null; }
    if (!req) return; /* overlay-only mode */
    try {
      var p = req.call(element);
      if (p && typeof p.then === 'function') {
        p.then(function () {
          if (document.fullscreenElement === element ||
              document.webkitFullscreenElement === element) {
            nativeConfirmed = true; forgetNativeFailure();
          }
        }).catch(function () {
          rememberNativeFailure(); /* overlay stays up regardless */
        });
      } else if (document.fullscreenElement === element ||
                 document.webkitFullscreenElement === element) {
        nativeConfirmed = true;
      }
    } catch (e) {
      rememberNativeFailure(); /* overlay stays up regardless */
    }
  }
  function exit() {
    if (watchdogId) { clearTimeout(watchdogId); watchdogId = null; }
    var wasActive = active;
    active = false;
    nativeConfirmed = false;
    try { hideOverlay(); } catch (e) {
      document.body.classList.remove('fs-lock');
    }
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        var ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) {
          var p = ex.call(document);
          if (p && typeof p.catch === 'function') p.catch(function () {});
        }
      }
    } catch (e) {}
    if (wasActive) notify();
  }
  function onFsChange() {
    var stillFs = document.fullscreenElement === element ||
      document.webkitFullscreenElement === element;
    if (stillFs) { nativeConfirmed = true; forgetNativeFailure(); return; }
    /* Only a confirmed native session ending (ESC / browser UI) closes the
       overlay. Stray events in overlay-only mode are ignored. */
    if (!stillFs && active && nativeConfirmed) exit();
  }
  function onFsError() { rememberNativeFailure(); }
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  document.addEventListener('fullscreenerror', onFsError);
  document.addEventListener('webkitfullscreenerror', onFsError);
  return {
    enter: enter,
    exit: exit,
    isActive: function () { return active; }
  };
}

var pomoFsEl = document.getElementById('pomoFs');
var pomoRing = document.getElementById('pomoRing');
function syncPomoLabels() {
  var running = pomo.getState().running;
  document.getElementById('pomoToggle').textContent = running ? 'إيقاف مؤقت' : (pomo.getState().started ? 'استئناف' : 'بدء');
  pomoFsEl.classList.toggle('paused', !running);
  document.getElementById('pomoFsPaused').classList.toggle('hidden', running);
}
var pomoFsView = createFullscreenView(pomoFsEl, function (active) {
  syncPomoLabels();
  if (active) {
    requestWakeLock();
    try { document.getElementById('pomoFsClockBtn').focus({ preventScroll: true }); } catch (e) {}
  } else {
    releaseWakeLock();
    try { document.getElementById('pomoToggle').focus({ preventScroll: true }); } catch (e) {}
  }
});
/* Keep the screen awake during a fullscreen focus session (best effort) */
var wakeLock = null;
function requestWakeLock() {
  try {
    if (navigator.wakeLock && navigator.wakeLock.request) {
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
      }).catch(function () {});
    }
  } catch (e) {}
}
function releaseWakeLock() {
  try {
    if (wakeLock) {
      var p = wakeLock.release();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    }
  } catch (e) {}
  wakeLock = null;
}
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible' && pomoFsView.isActive()) requestWakeLock();
});
function renderPomo(secondsLeft, phase) {
  var label = phase === 'focus' ? 'جلسة تركيز' : 'استراحة قصيرة';
  document.getElementById('pomoClock').textContent = fmtClock(secondsLeft);
  document.getElementById('pomoPhase').textContent = label;
  document.getElementById('pomoCard').classList.toggle('break', phase === 'break');
  document.getElementById('pomoFsClock').textContent = fmtClock(secondsLeft);
  document.getElementById('pomoFsPhase').textContent = phase === 'focus' ? 'جلسة تركيز' : 'استراحة';
  pomoFsEl.classList.toggle('break', phase === 'break');
  var ring = ringProgress(secondsLeft, phase === 'focus' ? 25 * 60 : 5 * 60, 94);
  pomoRing.style.strokeDasharray = ring.circumference;
  pomoRing.style.strokeDashoffset = ring.dashOffset;
  document.title = fmtClock(secondsLeft) + ' · مذاكرتي';
}
function renderPomoSubject() {
  var sel = document.getElementById('pomoSubject');
  sel.innerHTML = '<option value="">عام (من غير مادة)</option>' + state.subjects.map(function (s) {
    return '<option value="' + s.id + '">' + esc(s.name) + '</option>';
  }).join('');
  sel.value = state.pomoSubjectId || '';
  var subj = state.pomoSubjectId ? subjectById(state.pomoSubjectId) : null;
  document.getElementById('pomoFsSubject').textContent = subj ? subj.name : '';
}
document.getElementById('pomoSubject').addEventListener('change', function () {
  state.pomoSubjectId = this.value || null;
  saveState(state);
  renderPomoSubject();
});
var pomo = createPomodoro(
  renderPomo,
  function (finished) {
    if (finished === 'focus') {
      var key = state.pomoSubjectId || 'general';
      state.focusMinutes[key] = (state.focusMinutes[key] || 0) + 25;
      recordActivity();
      saveState(state);
      renderStats();
    }
    beep();
    ['pomoCard', 'pomoFs'].forEach(function (id) {
      var el = document.getElementById(id);
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    });
  }
);
/* initial ring: full circle at 25:00 */
(function () {
  var ring = ringProgress(25 * 60, 25 * 60, 94);
  pomoRing.style.strokeDasharray = ring.circumference;
  pomoRing.style.strokeDashoffset = ring.dashOffset;
})();
function primeAudio() {  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      var p = audioCtx.resume();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    }
  } catch (e) {}
}
document.getElementById('pomoToggle').addEventListener('click', function () {
  if (pomo.getState().running) {
    pomo.pause();
    syncPomoLabels();
  } else {
    /* Timer first, always. Fullscreen/audio are enhancements that must
       never block or break the start (mobile freeze fix, v4.1). */
    pomo.start();
    syncPomoLabels();
    try { primeAudio(); } catch (e) {}
    try { pomoFsView.enter(); } catch (e) {}
  }
});
document.getElementById('pomoFsClockBtn').addEventListener('click', function () {
  if (pomo.getState().running) {
    pomo.pause();
  } else {
    primeAudio();
    pomo.start();
  }
  syncPomoLabels();
});
document.getElementById('pomoFsExit').addEventListener('click', function () {
  pomoFsView.exit();
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && pomoFsView.isActive()) pomoFsView.exit();
});
document.getElementById('pomoReset').addEventListener('click', function () {
  pomo.reset();
  pomoFsView.exit();
  document.getElementById('pomoToggle').textContent = 'بدء';
  document.title = 'مذاكرتي';
});

/* ---------- Theme ---------- */
var THEME_KEY = 'mozakarti-theme';
function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (e) {}
}
/* Initial theme class is set pre-paint by the inline script in index.html (single source). */
document.getElementById('themeToggle').addEventListener('click', function () {
  var root = document.documentElement;
  root.classList.add('theming');
  applyTheme(!root.classList.contains('dark'));
  setTimeout(function () { root.classList.remove('theming'); }, 450);
});

/* ---------- Notifications (opt-in only; never auto-prompt) ---------- */
function notifSupported() { return 'Notification' in window; }
function renderNotifStatus() {
  var btn = document.getElementById('notifBtn');
  var status = document.getElementById('notifStatus');
  if (!notifSupported()) {
    btn.classList.add('hidden');
    status.textContent = 'المتصفح ده لا يدعم تنبيهات النظام، فالتذكير هيظهر داخل الموقع بس.';
    return;
  }
  if (Notification.permission === 'granted') {
    btn.classList.add('hidden');
    status.textContent = 'تنبيهات المتصفح مفعلة: هننبهك مرة في اليوم لو في مهام متأخرة أو مستحقة.';
  } else if (Notification.permission === 'denied') {
    btn.classList.add('hidden');
    status.textContent = 'تنبيهات المتصفح محظورة من إعدادات المتصفح، فالتذكير هيظهر داخل الموقع بس.';
  }
}
document.getElementById('notifBtn').addEventListener('click', function () {
  if (!notifSupported()) return;
  Notification.requestPermission().then(function () {
    renderNotifStatus();
    maybeNotify();
  }).catch(function () {});
});
function maybeNotify() {
  if (!notifSupported() || Notification.permission !== 'granted') return;
  if (state.notifiedOn === todayISO()) return;
  var r = reminderTasks(state.tasks, todayISO());
  var total = r.overdue.length + r.today.length;
  if (!total) return;
  try {
    new Notification('مذاكرتي — تذكير بالمهام', {
      body: 'عندك ' + total + ' مهمة متأخرة أو مستحقة النهاردة.',
      icon: 'icon-192.png'
    });
    state.notifiedOn = todayISO();
    saveState(state);
  } catch (e) { /* in-site banner still shows */ }
}
/* ---------- PWA: offline shell when hosted over HTTPS/localhost ---------- */
if ('serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  });
}

document.getElementById('newTaskDate').value = todayISO();
render();
renderPomoSubject();
renderNotifStatus();
maybeNotify();
