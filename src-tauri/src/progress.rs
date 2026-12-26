// Ход установки. Каждый этап занимает свой кусок общей полосы (от и до), доли считает install.rs по мегабайтам.
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Event {
    pub stage: &'static str,
    /// Что происходит, словами для игрока
    pub text: String,
    pub done: u64,
    pub total: u64,
    /// "bytes", "count" или "" (сколько осталось, неизвестно)
    pub unit: &'static str,
    /// Готовность всего, от 0 до 1
    pub overall: f64,
    pub note: String,
}

struct State {
    event: Event,
    from: f64,
    to: f64,
    sent: Instant,
}

#[derive(Clone)]
pub struct Progress(Arc<Mutex<State>>, Arc<dyn Fn(&Event) + Send + Sync>);

impl Progress {
    pub fn new(send: impl Fn(&Event) + Send + Sync + 'static) -> Self {
        let event = Event { stage: "", text: String::new(), done: 0, total: 0, unit: "", overall: 0.0, note: String::new() };
        Self(Arc::new(Mutex::new(State { event, from: 0.0, to: 0.0, sent: Instant::now() })), Arc::new(send))
    }

    pub fn silent() -> Self {
        Self::new(|_| {})
    }

    /// Начать этап, который кончится на отметке `to` (0..1)
    pub fn stage(&self, stage: &'static str, text: impl Into<String>, to: f64) {
        let mut s = self.0.lock().unwrap();
        s.from = s.to.max(s.event.overall);
        s.to = to.max(s.from);
        s.event = Event { stage, text: text.into(), done: 0, total: 0, unit: "", overall: s.from, note: String::new() };
        s.sent = Instant::now();
        (self.1)(&s.event);
    }

    /// Поменять слова, не меняя этап
    pub fn say(&self, text: impl Into<String>, note: impl Into<String>) {
        let mut s = self.0.lock().unwrap();
        (s.event.text, s.event.note) = (text.into(), note.into());
        (self.1)(&s.event);
    }

    pub fn bytes(&self, done: u64, total: u64) {
        self.step("bytes", done, total);
    }

    pub fn count(&self, done: u64, total: u64) {
        self.step("count", done, total);
    }

    /// Когда счёта нет: сколько примерно сделано от этапа, 0..1
    pub fn creep(&self, part: f64) {
        let mut s = self.0.lock().unwrap();
        s.event.overall = (s.from + (s.to - s.from) * part.min(1.0)).max(s.event.overall);
        (s.event.unit, s.event.done, s.event.total) = ("", 0, 0);
        (self.1)(&s.event);
    }

    fn step(&self, unit: &'static str, done: u64, total: u64) {
        let mut s = self.0.lock().unwrap();
        let part = if total == 0 { 0.0 } else { (done as f64 / total as f64).min(1.0) };
        // Полоса никогда не идёт назад, даже если файл пришлось качать заново
        let overall = (s.from + (s.to - s.from) * part).max(s.event.overall);
        (s.event.unit, s.event.done, s.event.total, s.event.overall) = (unit, done.min(total), total, overall);
        // Чаще десяти раз в секунду окну это не нужно
        if s.sent.elapsed().as_millis() < 100 && done < total {
            return;
        }
        s.sent = Instant::now();
        (self.1)(&s.event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_fill_the_bar_in_order_and_never_go_back() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        let p = Progress::new(move |e| s.lock().unwrap().push(e.overall));
        p.stage("a", "", 0.5);
        p.bytes(10, 10);
        p.bytes(1, 10);
        p.stage("b", "", 1.0);
        p.count(2, 2);
        let v = seen.lock().unwrap().clone();
        assert!(v.windows(2).all(|w| w[0] <= w[1]), "{v:?}");
        assert_eq!(v.last(), Some(&1.0));
    }
}
