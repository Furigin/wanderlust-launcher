// Остановка установки. Весь ход установки это один future: когда игрок нажал «Остановить», мы просто бросаем его.
// Вместе с ним сразу закрываются все загрузки, а запущенные процессы убиваются (kill_on_drop).
use tokio::sync::watch;

static STOP: std::sync::LazyLock<watch::Sender<bool>> = std::sync::LazyLock::new(|| watch::channel(false).0);

pub fn request() {
    STOP.send_replace(true);
}

/// Выполняет работу, пока её не остановили
pub async fn unless_stopped<T>(work: impl std::future::Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    STOP.send_replace(false);
    let mut stop = STOP.subscribe();
    tokio::select! {
        r = work => r,
        _ = stop.wait_for(|s| *s) => Err(crate::trouble::Trouble::cancel().into()),
    }
}

/// Для долгих циклов в отдельном потоке, которые бросить нельзя
pub fn requested() -> bool {
    *STOP.borrow()
}
