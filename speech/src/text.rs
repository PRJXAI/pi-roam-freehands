use anyhow::Result;
use rust_py3langid::Identifier;

pub fn identifier() -> Result<Identifier> {
    let id = Identifier::new()?;
    // Only languages supported by Parakeet TDT 0.6B v3, not the TTS list.
    id.set_languages(&[
        "en", "es", "fr", "de", "bg", "hr", "cs", "da", "nl", "et", "fi", "el", "hu", "it", "lv",
        "lt", "mt", "pl", "pt", "ro", "sk", "sl", "sv", "ru", "uk",
    ])?;
    Ok(id)
}

pub fn language(id: &Identifier, text: &str) -> String {
    // A few very short greetings/answers have too few features for n-grams.
    match text
        .trim_matches(|c: char| !c.is_alphabetic())
        .to_lowercase()
        .as_str()
    {
        "ciao" | "grazie" | "buongiorno" | "sì" => "it".into(),
        "hi" | "hello" | "thanks" | "yes" | "ok" | "okay" | "no" => "en".into(),
        _ => id.identify(text).language,
    }
}

pub fn clear(text: &str) -> bool {
    const FILLERS: &[&str] = &[
        "uh",
        "ah",
        "eh",
        "oh",
        "huh",
        "aha",
        "um",
        "uhm",
        "ehm",
        "music",
        "noise",
        "silence",
        "applause",
        "laughter",
        "inaudible",
        "musica",
        "rumore",
        "silenzio",
        "applausi",
        "risate",
        "incomprensibile",
    ];
    if text.len() > 4096 || text.chars().any(char::is_control) {
        return false;
    }
    let lower = text.trim().trim_end_matches(['.', '!', '?']).to_lowercase();
    if lower.starts_with(['[', '<', '(']) && lower.ends_with([']', '>', ')']) {
        return false; // e.g. [background noise]
    }
    lower.split(|c: char| !c.is_alphanumeric()).any(|word| {
        word.chars().nth(1).is_some()
            && !FILLERS.contains(&word)
            && !word.chars().all(|c| matches!(c, 'h' | 'm'))
    })
}
