// Новости: посты из Telegram, которые собирает сайт сезона (/api/news), и лента news_feed из манифеста.
use crate::manifest::NewsItem;
use serde::Serialize;

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Post {
    pub date: String,
    pub title: String,
    pub text: String,
    pub image: String,
    pub url: String,
}

pub async fn load(url: &str, own: &[NewsItem]) -> Vec<Post> {
    let mut posts: Vec<Post> = own.iter().map(|n| Post { date: n.date.clone(), title: n.title.clone(), text: n.text.clone(), url: n.url.clone(), ..Default::default() }).collect();
    if let Ok(body) = crate::net::bytes(url, 2).await {
        if let Ok(json) = serde_json::from_slice(&body) {
            posts.extend(parse(&json, url));
        }
    }
    posts
}

fn parse(json: &serde_json::Value, base: &str) -> Vec<Post> {
    let base = reqwest::Url::parse(base).ok();
    let empty = Vec::new();
    json["posts"].as_array().unwrap_or(&empty).iter().take(12).filter_map(|p| {
        let text: String = p["text"].as_array()?.iter().filter_map(|t| t["t"].as_str()).collect();
        // У видео показываем обложку
        let image = p["media"].as_array().and_then(|m| m.first()).and_then(|m| m["poster"].as_str().or(if m["type"] == "photo" { m["src"].as_str() } else { None }));
        Some(Post {
            date: russian_date(p["date"].as_str()?),
            text: text.trim().to_string(),
            image: image.and_then(|i| Some(base.as_ref()?.join(i).ok()?.to_string())).unwrap_or_default(),
            url: p["id"].as_str().map(|id| format!("https://t.me/{id}")).unwrap_or_default(),
            ..Default::default()
        })
    }).collect()
}

fn russian_date(iso: &str) -> String {
    use chrono::{Datelike, Local};
    const MONTHS: [&str; 12] = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
    chrono::DateTime::parse_from_rfc3339(iso).map(|d| d.with_timezone(&Local)).map_or(String::new(), |d| format!("{} {}", d.day(), MONTHS[d.month0() as usize]))
}

#[cfg(test)]
mod tests {
    #[test]
    fn site_answer_becomes_posts() {
        let j = serde_json::json!({"posts": [{"id": "chan/5", "date": "2026-12-24T12:00:00+00:00", "channel": "chan", "text": [{"t": "Радио "}, {"t": "играет", "b": 1}], "media": [{"type": "photo", "src": "/api/media?u=x"}]}, {"id": "мусор"}]});
        let p = super::parse(&j, "https://site.dev/api/news");
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].date.as_str(), p[0].text.as_str(), p[0].image.as_str(), p[0].url.as_str()), ("24 декабря", "Радио играет", "https://site.dev/api/media?u=x", "https://t.me/chan/5"));
    }
}
