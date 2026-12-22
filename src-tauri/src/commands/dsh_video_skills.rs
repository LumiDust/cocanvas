use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::Manager;

const MAX_FILE_BYTES: u64 = 32 * 1024;
const SOURCES: &[(&str, &[&str])] = &[
    (
        "h3-prompt-writing",
        &["base-en.txt", "ref-en.txt", "performance-en.txt"],
    ),
    (
        "minimax-h3-prompt-collaborator",
        &["ref2va-zh.md", "multiframe-zh.md", "performance-zh.md"],
    ),
    ("minimax-h3-first-person-shorts", &["first-person-v3.md"]),
    (
        "minimax-h3-character-swap",
        &[
            "single-ref2va.md",
            "single-character-swap-lora.md",
            "dual-ref2va.md",
        ],
    ),
    ("minimax-h3-clipstream-continuation", &[]),
    ("minimax-h3-video-preprocess", &[]),
    ("scail2-character-replacement", &[]),
];

#[derive(Serialize)]
pub struct DshReference {
    name: &'static str,
    text: String,
}

#[derive(Serialize)]
pub struct DshSkill {
    id: &'static str,
    markdown: String,
    references: Vec<DshReference>,
    omitted: Vec<&'static str>,
}

#[derive(Serialize)]
pub struct DshSkillBundle {
    skills: Vec<DshSkill>,
    unavailable: Vec<&'static str>,
}

fn regular(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reject junctions, symbolic links, clouds and other reparse points.
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !metadata.file_type().is_symlink()
}

fn bounded_text(root: &Path, segments: &[&str]) -> Option<String> {
    let mut path = PathBuf::from(root);
    for (i, segment) in segments.iter().enumerate() {
        path.push(segment);
        let meta = fs::symlink_metadata(&path).ok()?;
        if !regular(&meta) {
            return None;
        }
        if i + 1 != segments.len() {
            if !meta.is_dir() {
                return None;
            }
        } else if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return None;
        }
    }
    let canonical = fs::canonicalize(&path).ok()?;
    if !canonical.starts_with(root) {
        return None;
    }
    let file = fs::File::open(canonical).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn load_from_home(home: &Path) -> Result<DshSkillBundle, String> {
    let home = fs::canonicalize(home).map_err(|_| "DSH skill home unavailable".to_string())?;
    let mut bundle = DshSkillBundle {
        skills: Vec::new(),
        unavailable: Vec::new(),
    };
    // No caller-controlled paths, directory traversal, network, tool registration, or script loading.
    for &(id, sources) in SOURCES {
        let prefix = [".dsh", "skills", id];
        let Some(markdown) = bounded_text(&home, &[prefix[0], prefix[1], id, "SKILL.md"]) else {
            bundle.unavailable.push(id);
            continue;
        };
        let mut skill = DshSkill {
            id,
            markdown,
            references: Vec::new(),
            omitted: Vec::new(),
        };
        for &name in sources {
            match bounded_text(&home, &[prefix[0], prefix[1], id, "references", name]) {
                Some(text) => skill.references.push(DshReference { name, text }),
                None => skill.omitted.push(name),
            }
        }
        bundle.skills.push(skill);
    }
    Ok(bundle)
}

#[tauri::command]
pub async fn read_dsh_video_prompt_skills(app: tauri::AppHandle) -> Result<DshSkillBundle, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| "DSH skill home unavailable".to_string())?;
    tauri::async_runtime::spawn_blocking(move || load_from_home(&home))
        .await
        .map_err(|_| "DSH skill read interrupted".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_named_text_from_the_scoped_fixture() {
        let home = tempfile::tempdir().unwrap();
        let skill = home.path().join(".dsh/skills/h3-prompt-writing");
        fs::create_dir_all(skill.join("references")).unwrap();
        fs::write(skill.join("SKILL.md"), "main skill").unwrap();
        fs::write(skill.join("references/ref-en.txt"), "valid reference").unwrap();
        fs::write(skill.join("references/performance-en.txt"), vec![0xff]).unwrap();
        fs::write(
            skill.join("references/base-en.txt"),
            vec![b'x'; MAX_FILE_BYTES as usize + 1],
        )
        .unwrap();
        fs::write(skill.join("references/other.md"), "not allowlisted").unwrap();
        fs::create_dir_all(home.path().join(".dsh/skills/unrelated")).unwrap();
        fs::write(
            home.path().join(".dsh/skills/unrelated/SKILL.md"),
            "not allowlisted",
        )
        .unwrap();
        let read = load_from_home(home.path()).unwrap();
        assert_eq!(read.skills.len(), 1);
        assert_eq!(read.skills[0].id, "h3-prompt-writing");
        assert_eq!(read.skills[0].markdown, "main skill");
        assert_eq!(read.skills[0].references.len(), 1);
        assert_eq!(read.skills[0].references[0].name, "ref-en.txt");
        assert_eq!(read.skills[0].references[0].text, "valid reference");
        assert_eq!(
            read.skills[0].omitted,
            ["base-en.txt", "performance-en.txt"]
        );
        assert_eq!(read.unavailable.len(), SOURCES.len() - 1);
    }
}
