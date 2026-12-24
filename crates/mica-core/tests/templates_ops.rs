//! Tests for template variable expansion, rendering, isolation and save-as-template.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    CreateNoteOptions, FrontmatterFormat, GraphOptions, MicaError, NoteId, TemplateContext,
    TemplateDateTime, TemplateLocale, VarValues, VaultConfig, VaultIndex, VaultStore, add_offset,
    audit_vault, create_note, create_note_with_cursor, expand_variables, export_graph, format_date,
    get_template, iso_week, list_templates, list_templates_with_diagnostics, render_template,
    restore_trash_entry, save_note_as_template, search_notes, trash_note, weekday_name,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn fixed_now() -> TemplateDateTime {
    TemplateDateTime::from_ymd_hms(2024, 12, 25, 14, 30, 45)
}

fn base_vars() -> VarValues {
    VarValues {
        now: fixed_now(),
        locale: TemplateLocale::En,
        title: Some("My Note".to_owned()),
        filename: Some("my-note".to_owned()),
        folder: Some("journal".to_owned()),
        clipboard: Some("pasted".to_owned()),
    }
}

fn expand(input: &str) -> String {
    expand_variables(input, &base_vars()).0
}

#[test]
fn date_and_time_variables_expand() {
    assert_eq!(expand("{{date}}"), "2024-12-25");
    assert_eq!(expand("{{time}}"), "14:30");
    assert_eq!(expand("{{datetime}}"), "2024-12-25 14:30");
    assert_eq!(expand("{{weekday}}"), "Wednesday");
    assert_eq!(expand("{{week}}"), "52");
    assert_eq!(expand("{{date:YYYY/MM/DD}}"), "2024/12/25");
    assert_eq!(expand("{{date:%Y-%m-%d}}"), "2024-12-25");
    assert_eq!(
        expand("{{date:YYYY-MM-DD HH:mm:ss}}"),
        "2024-12-25 14:30:45"
    );
    assert_eq!(expand("{{date:%y/%m/%d %H:%M:%S}}"), "24/12/25 14:30:45");
    assert_eq!(expand("{{date:+1d}}"), "2024-12-26");
    assert_eq!(expand("{{date:-1w}}"), "2024-12-18");
    assert_eq!(expand("{{date:+1m}}"), "2025-01-25");
    assert_eq!(expand("{{date:+1y}}"), "2025-12-25");
    assert_eq!(expand("{{date:+1d:YYYY/MM/DD}}"), "2024/12/26");
}

#[test]
fn weekday_locale_and_date_math_edge_cases() {
    assert_eq!(weekday_name(2024, 12, 25, TemplateLocale::Zh), "星期三");
    let mut zh = base_vars();
    zh.locale = TemplateLocale::Zh;
    assert_eq!(expand_variables("{{weekday}}", &zh).0, "星期三");

    let jan31 = TemplateDateTime::from_ymd_hms(2024, 1, 31, 9, 0, 0);
    assert_eq!(add_offset(jan31, 1, 'm').day, 29);
    assert_eq!(add_offset(jan31, 1, 'm').month, 2);
    let non_leap = TemplateDateTime::from_ymd_hms(2023, 1, 31, 0, 0, 0);
    assert_eq!(add_offset(non_leap, 1, 'm').day, 28);
    let leap = TemplateDateTime::from_ymd_hms(2024, 2, 29, 0, 0, 0);
    assert_eq!(add_offset(leap, 1, 'y').day, 28);
    assert_eq!(add_offset(leap, 1, 'y').month, 2);
    assert_eq!(iso_week(2021, 1, 1), 53);
    assert_eq!(iso_week(2021, 1, 4), 1);
    assert_eq!(format_date(leap, "YYYY-MM-DD"), "2024-02-29");
}

#[test]
fn note_interactive_and_unknown_variables() {
    assert_eq!(
        expand("{{title}}|{{filename}}|{{folder}}|{{clipboard}}"),
        "My Note|my-note|journal|pasted"
    );
    let mut missing = base_vars();
    missing.clipboard = None;
    missing.title = None;
    missing.filename = None;
    missing.folder = None;
    assert_eq!(
        expand_variables("{{title}}{{filename}}{{folder}}{{clipboard}}", &missing).0,
        ""
    );
    assert_eq!(
        expand("{{unknown}} {{date:bogus:+1}} {{date:+1x}}"),
        "{{unknown}} bogus:+1 {{date:+1x}}"
    );

    let (rendered, cursor) = expand_variables("你好{{cursor}}世界{{cursor}}!", &base_vars());
    assert_eq!(rendered, "你好世界!");
    assert_eq!(cursor, Some(2));
    let (no_cursor, none) = expand_variables("plain", &base_vars());
    assert_eq!(no_cursor, "plain");
    assert_eq!(none, None);
}

#[test]
fn list_and_get_templates_read_frontmatter_and_sort_names() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/zeta.md",
        "---\ntags: [b]\nicon: 🚀\n---\n# Zeta\n",
    );
    write_file(
        dir.path(),
        "templates/alpha.md",
        "---\ntitle_format: \"{{date}} Daily\"\ntags: [a, b]\n---\n# Alpha\n",
    );
    write_file(dir.path(), "templates/nested/deep.md", "# Deep\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let templates = list_templates(&store, &config).unwrap();
    let names: Vec<&str> = templates.iter().map(|info| info.name.as_str()).collect();
    assert_eq!(names, vec!["alpha", "nested/deep", "zeta"]);
    assert_eq!(templates[0].path, "templates/alpha.md");
    assert_eq!(templates[0].title_format.as_deref(), Some("{{date}} Daily"));
    assert_eq!(templates[0].tags, vec!["a".to_owned(), "b".to_owned()]);
    assert_eq!(templates[2].icon.as_deref(), Some("🚀"));

    let detail = get_template(&store, &config, "alpha").unwrap();
    assert_eq!(detail.info.name, "alpha");
    assert!(detail.content.contains("# Alpha"));
    assert!(matches!(
        get_template(&store, &config, "missing").unwrap_err(),
        MicaError::TemplateNotFound(_)
    ));
    for bad in ["", "../escape", "/abs", ".hidden/x", "a//b"] {
        assert!(get_template(&store, &config, bad).is_err(), "name {bad:?}");
    }
}

#[test]
fn render_template_merges_frontmatter_and_computes_cursor() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/daily.md",
        concat!(
            "---\n",
            "title_format: \"{{date:YYYY-MM-DD}} 日志\"\n",
            "tags: [daily, shared]\n",
            "aliases: [d]\n",
            "icon: 📝\n",
            "cover: cover.png\n",
            "author: me\n",
            "created: 2020-01-01\n",
            "updated: 2020-01-02\n",
            "---\n\n",
            "# {{title}}\n\n",
            "{{folder}}/{{filename}} {{date}} {{time}} {{weekday}} W{{week}}\n",
            "{{clipboard}}\n",
            "{{cursor}}tail\n",
        ),
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let ctx = TemplateContext {
        title: Some("My Day".to_owned()),
        folder: "journal".to_owned(),
        clipboard: Some("pasted".to_owned()),
        now: fixed_now(),
        locale: TemplateLocale::En,
    };
    let options = CreateNoteOptions {
        title: "My Day".to_owned(),
        path: Some(NoteId::new("journal/my-day.md").unwrap()),
        tags: vec!["extra".to_owned()],
        ..CreateNoteOptions::default()
    };
    let rendered = render_template(&store, &config, "daily", &ctx, &options).unwrap();
    assert_eq!(rendered.id.as_str(), "journal/my-day.md");
    assert_eq!(rendered.title, "My Day");
    assert!(
        rendered.content.contains("title: My Day"),
        "{}",
        rendered.content
    );
    assert!(rendered.content.contains("shared"), "{}", rendered.content);
    assert!(rendered.content.contains("extra"), "{}", rendered.content);
    assert!(rendered.content.contains("d"), "{}", rendered.content);
    assert!(rendered.content.contains("📝"), "{}", rendered.content);
    assert!(
        rendered.content.contains("cover.png"),
        "{}",
        rendered.content
    );
    assert!(
        rendered.content.contains("author: me"),
        "{}",
        rendered.content
    );
    assert!(rendered.content.contains("created: 2024-12-25T14:30:45Z"));
    assert!(!rendered.content.contains("title_format"));
    assert!(!rendered.content.contains("2020-01-01"));
    assert!(!rendered.content.contains("updated:"));
    assert!(rendered.content.contains("# My Day"));
    assert!(
        rendered
            .content
            .contains("journal/my-day 2024-12-25 14:30 Wednesday W52")
    );
    assert!(rendered.content.contains("pasted"));
    let offset = rendered.cursor_offset.unwrap();
    assert_eq!(rendered.content.chars().nth(offset), Some('t'));

    let generated_ctx = TemplateContext {
        title: None,
        ..ctx.clone()
    };
    let generated = render_template(
        &store,
        &config,
        "daily",
        &generated_ctx,
        &CreateNoteOptions {
            path: Some(NoteId::new("generated.md").unwrap()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    assert_eq!(generated.title, "2024-12-25 日志");
    assert!(generated.content.contains("title: 2024-12-25 日志"));

    write_file(
        dir.path(),
        "templates/plain.md",
        "No title format {{cursor}}\n",
    );
    let err = render_template(
        &store,
        &config,
        "plain",
        &generated_ctx,
        &CreateNoteOptions::default(),
    )
    .unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)));

    let missing_clip = TemplateContext {
        clipboard: None,
        ..ctx.clone()
    };
    let no_clip = render_template(&store, &config, "daily", &missing_clip, &options).unwrap();
    assert!(!no_clip.content.contains("pasted"));
}

#[test]
fn templates_are_excluded_from_index_graph_search_and_audit() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\nUnique body word.\n");
    write_file(
        dir.path(),
        "templates/secret.md",
        "---\ntags: [hidden]\n---\n\n# Template\n\nzzunique template token\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    assert_eq!(index.notes().len(), 1);
    assert!(index.notes().contains_key(&NoteId::new("note.md").unwrap()));
    assert!(
        !index
            .notes()
            .contains_key(&NoteId::new("templates/secret.md").unwrap())
    );

    let hits = search_notes(&index, Some(&store), "zzunique", &Default::default(), 10).unwrap();
    assert!(hits.is_empty(), "{hits:?}");
    let graph = export_graph(&index, &GraphOptions::default()).unwrap();
    assert!(
        graph
            .nodes
            .iter()
            .all(|node| node.id != "templates/secret.md")
    );
    let report = audit_vault(&index, &store).unwrap();
    assert!(
        report
            .orphan_notes
            .iter()
            .all(|id| id.as_str() != "templates/secret.md")
    );
    let folders = store.list_folders().unwrap();
    assert!(folders.contains(&"templates".to_owned()), "{folders:?}");
}

#[test]
fn custom_templates_dir_is_honored_and_save_strips_timestamps() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig {
        templates: mica_core::TemplatesConfig {
            dir: "meta/templates".to_owned(),
        },
        ..VaultConfig::default()
    };
    write_file(
        dir.path(),
        "note.md",
        concat!(
            "---\n",
            "title: Source\n",
            "tags: [src]\n",
            "aliases: [s]\n",
            "created: 2020-01-01T00:00:00Z\n",
            "updated: 2020-01-02T00:00:00Z\n",
            "custom: keep\n",
            "---\n\n",
            "# Source\n\nBody text.\n",
        ),
    );
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let from = NoteId::new("note.md").unwrap();
    let info = save_note_as_template(&store, &config, &from, "saved").unwrap();
    assert_eq!(info.name, "saved");
    assert_eq!(info.path, "meta/templates/saved.md");
    assert_eq!(info.tags, vec!["src".to_owned()]);
    let raw = fs::read_to_string(dir.path().join("meta/templates/saved.md")).unwrap();
    assert!(!raw.contains("created"), "{raw}");
    assert!(!raw.contains("updated"), "{raw}");
    assert!(raw.contains("custom: keep"), "{raw}");
    assert!(raw.contains("Body text."), "{raw}");
    assert!(matches!(
        save_note_as_template(&store, &config, &from, "saved").unwrap_err(),
        MicaError::NoteAlreadyExists(_)
    ));
    let templates = list_templates(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0].name, "saved");

    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    assert!(index.notes().contains_key(&from));
    assert!(
        !index
            .notes()
            .contains_key(&NoteId::new("meta/templates/saved.md").unwrap())
    );
    let template_id = NoteId::new("meta/templates/saved.md").unwrap();
    let report = trash_note(&store, &mut index, &template_id).unwrap();
    assert_eq!(report.entry.original_path, "meta/templates/saved.md");
    assert!(!dir.path().join("meta/templates/saved.md").exists());
}

#[test]
fn create_note_with_template_returns_cursor_and_writes_note() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/daily.md",
        "---\ntitle_format: \"Daily {{date}}\"\n---\n# {{title}}\n\n{{cursor}}body\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        path: Some(NoteId::new("daily.md").unwrap()),
        template: Some("daily".to_owned()),
        clipboard: Some("clip".to_owned()),
        locale: Some(TemplateLocale::En),
        tz_offset_minutes: Some(0),
        format: Some(FrontmatterFormat::Yaml),
        ..CreateNoteOptions::default()
    };
    let (summary, cursor) = create_note_with_cursor(&store, &mut index, &config, &options).unwrap();
    assert_eq!(summary.id.as_str(), "daily.md");
    assert!(cursor.is_some());
    assert!(summary.title.starts_with("Daily "));
    let content = fs::read_to_string(dir.path().join("daily.md")).unwrap();
    assert_eq!(content.chars().nth(cursor.unwrap()), Some('b'));
    assert!(
        index
            .notes()
            .contains_key(&NoteId::new("daily.md").unwrap())
    );
}

#[test]
fn templates_config_defaults_env_patch_and_validation() {
    use mica_core::config::validate_templates_dir;
    use mica_core::{
        ConfigOverrides, ConfigSource, TemplatesConfigPatch, VaultConfigPatch, apply_config_patch,
        resolve_vault_config,
    };
    let dir = TempDir::new().unwrap();
    let (config, resolved) =
        resolve_vault_config(dir.path(), &ConfigOverrides::default(), |_| None).unwrap();
    assert_eq!(config.templates.dir, "templates");
    assert_eq!(resolved.templates.dir.value, "templates");
    assert_eq!(resolved.templates.dir.source, ConfigSource::Default);

    let (config, resolved) = resolve_vault_config(dir.path(), &ConfigOverrides::default(), |key| {
        (key == "MICA_TEMPLATES_DIR").then(|| "meta/tpl/".to_owned())
    })
    .unwrap();
    assert_eq!(config.templates.dir, "meta/tpl/");
    assert_eq!(resolved.templates.dir.source, ConfigSource::Env);
    assert_eq!(
        resolved.templates.dir.env_var.as_deref(),
        Some("MICA_TEMPLATES_DIR")
    );

    for bad in ["", "   ", "/abs", "../escape", ".mica/x", ".git/x"] {
        assert!(validate_templates_dir(bad).is_err(), "dir {bad:?}");
    }
    let patch = VaultConfigPatch {
        templates: Some(TemplatesConfigPatch {
            dir: Some("meta/tpl/".to_owned()),
        }),
        ..VaultConfigPatch::default()
    };
    let (patched, resolved) =
        apply_config_patch(dir.path(), &ConfigOverrides::default(), |_| None, &patch).unwrap();
    assert_eq!(patched.templates.dir, "meta/tpl/");
    assert_eq!(resolved.templates.dir.source, ConfigSource::File);
    let raw = fs::read_to_string(dir.path().join(".mica.toml")).unwrap();
    assert!(raw.contains("[templates]"), "{raw}");
    assert!(raw.contains("dir = \"meta/tpl/\""), "{raw}");
}

#[test]
fn list_templates_skips_unreadable_template_and_reports_diagnostic() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "templates/good.md", "# Good\n");
    std::fs::write(dir.path().join("templates/bad.md"), [0xff_u8, 0xfe]).unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let templates = list_templates(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0].name, "good");
    let (templates, diagnostics) = list_templates_with_diagnostics(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].path, "templates/bad.md");
    assert!(!diagnostics[0].message.is_empty());
}

#[test]
fn notes_created_under_templates_folder_stay_out_of_index() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "Template Note".to_owned(),
        folder: Some("templates".to_owned()),
        ..CreateNoteOptions::default()
    };
    let summary = create_note(&store, &mut index, &config, &options).unwrap();
    assert_eq!(summary.id.as_str(), "templates/template-note.md");
    assert!(index.get_note(&summary.id).is_none());
    let report = audit_vault(&index, &store).unwrap();
    assert_eq!(report.summary.total_notes, 0);
    assert!(report.orphan_notes.is_empty());
    assert!(report.file_diagnostics.is_empty());

    // Restoring a trashed template note also keeps it out of the index.
    let trash = trash_note(&store, &mut index, &summary.id).unwrap();
    restore_trash_entry(&store, &mut index, &trash.entry.id).unwrap();
    assert!(index.get_note(&summary.id).is_none());
}
