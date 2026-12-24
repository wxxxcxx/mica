//! Tests for template variable expansion, rendering, isolation and save-as-template.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    CreateNoteOptions, FrontmatterFormat, GraphOptions, MicaError, NoteId, TemplateContext,
    TemplateDateTime, TemplateLocale, VarValues, VaultConfig, VaultIndex, VaultStore, add_offset,
    audit_vault, create_note, create_note_with_cursor, create_note_with_cursor_outcome,
    delete_template, expand_variables, export_graph, format_date, get_template, iso_week,
    list_templates, list_templates_with_diagnostics, render_template, restore_trash_entry,
    save_note_as_template, search_notes, trash_note, weekday_name,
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
    assert!(rendered.content.contains("updated: 2024-12-25T14:30:45Z"));
    assert!(rendered.content.contains("# My Day"));
    assert!(
        rendered
            .content
            .contains("journal/my-day 2024-12-25 14:30 Wednesday W52")
    );
    assert!(rendered.content.contains("pasted"));
    let offset = rendered.cursor_offset.unwrap();
    assert_eq!(
        rendered.content.encode_utf16().nth(offset),
        Some(u16::from(b't'))
    );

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
    assert_eq!(
        content.encode_utf16().nth(cursor.unwrap()),
        Some(u16::from(b'b'))
    );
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

#[test]
fn templates_dir_validation_rejects_bypass_values() {
    use mica_core::config::validate_templates_dir;
    use mica_core::{
        ConfigOverrides, TemplatesConfigPatch, VaultConfigPatch, apply_config_patch,
        resolve_vault_config,
    };
    for bad in [".", "..\\outside", ".micaX", "a\\b", "notes//sub"] {
        assert!(
            validate_templates_dir(bad).is_err(),
            "expected templates.dir rejection for {bad:?}"
        );
    }
    let dir = TempDir::new().unwrap();
    let err = resolve_vault_config(dir.path(), &ConfigOverrides::default(), |key| {
        (key == "MICA_TEMPLATES_DIR").then(|| "..\\outside".to_owned())
    })
    .unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");

    let patch = VaultConfigPatch {
        templates: Some(TemplatesConfigPatch {
            dir: Some(".micaX".to_owned()),
        }),
        ..VaultConfigPatch::default()
    };
    assert!(apply_config_patch(dir.path(), &ConfigOverrides::default(), |_| None, &patch).is_err());
    assert!(!dir.path().join(".mica.toml").exists());
}

#[test]
fn template_rendering_uses_local_date_utc_timestamps_and_updated() {
    // 2024-01-01T18:00:00Z is 2024-01-02 02:00 at UTC+8.
    let utc = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_704_132_000);
    let local = TemplateDateTime::from_system_time_offset(utc, 480);
    assert_eq!((local.year, local.month, local.day), (2024, 1, 2));
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/dated.md",
        "---\ntitle_format: \"{{date}}\"\n---\n# {{title}}\n\n{{date}}\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let ctx = TemplateContext {
        title: None,
        folder: String::new(),
        clipboard: None,
        now: local,
        locale: TemplateLocale::En,
    };
    let rendered = render_template(
        &store,
        &config,
        "dated",
        &ctx,
        &CreateNoteOptions {
            path: Some(NoteId::new("dated.md").unwrap()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    assert_eq!(rendered.title, "2024-01-02");
    assert!(rendered.content.contains("created: 2024-01-01T18:00:00Z"));
    assert!(rendered.content.contains("updated: 2024-01-01T18:00:00Z"));
    assert!(rendered.content.contains("2024-01-02"));
}

#[test]
fn create_uses_date_baseline_final_folder_and_writes_updated() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/folder.md",
        "---\ntitle_format: \"{{date}}\"\n---\n# {{title}}\n\n{{folder}} {{date}}\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "Ignored".to_owned(),
        path: Some(NoteId::new("custom/dir/note.md").unwrap()),
        folder: Some("ignored".to_owned()),
        date: Some("2020-01-01".to_owned()),
        template: Some("folder".to_owned()),
        tz_offset_minutes: Some(480),
        locale: Some(TemplateLocale::En),
        ..CreateNoteOptions::default()
    };
    let outcome = create_note_with_cursor_outcome(&store, &mut index, &config, &options).unwrap();
    assert_eq!(outcome.value.0.id.as_str(), "custom/dir/note.md");
    let content = fs::read_to_string(dir.path().join("custom/dir/note.md")).unwrap();
    assert!(content.contains("custom/dir 2020-01-01"), "{content}");
    assert!(content.contains("created: 2020-01-01"), "{content}");
    assert!(content.contains("updated: 2020-01-01"), "{content}");
    assert!(!content.contains("ignored"), "{content}");
}

#[test]
fn frontmatter_variables_and_custom_date_modified_are_expanded_and_preserved() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/vars.md",
        concat!(
            "---\n",
            "tags: [\"tag-{{date}}\"]\n",
            "aliases: [\"alias-{{filename}}\"]\n",
            "icon: \"{{title}}\"\n",
            "cover: \"covers/{{filename}}.png\"\n",
            "author: \"{{title}}\"\n",
            "date: \"{{date}}\"\n",
            "modified: \"{{date}}\"\n",
            "---\n# {{title}}\n",
        ),
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let ctx = TemplateContext {
        title: Some("My Note".to_owned()),
        folder: String::new(),
        clipboard: None,
        now: fixed_now(),
        locale: TemplateLocale::En,
    };
    let rendered = render_template(
        &store,
        &config,
        "vars",
        &ctx,
        &CreateNoteOptions {
            path: Some(NoteId::new("my-note.md").unwrap()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    let c = &rendered.content;
    assert!(c.contains("tag-2024-12-25"), "{c}");
    assert!(c.contains("alias-my-note"), "{c}");
    assert!(c.contains("icon: My Note"), "{c}");
    assert!(c.contains("covers/my-note.png"), "{c}");
    assert!(c.contains("author: My Note"), "{c}");
    assert!(c.contains("date: 2024-12-25"), "{c}");
    assert!(c.contains("modified: 2024-12-25"), "{c}");
    assert!(c.contains("created: 2024-12-25T14:30:45Z"), "{c}");
    assert!(c.contains("updated: 2024-12-25T14:30:45Z"), "{c}");
}

#[test]
fn uppercase_md_extension_and_md_suffix_template_names_work() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "templates/upper.MD", "# Upper\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let templates = list_templates(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0].name, "upper");
    assert_eq!(templates[0].path, "templates/upper.MD");
    assert!(get_template(&store, &config, "upper").is_ok());
    assert!(get_template(&store, &config, "upper.md").is_ok());
    let ctx = TemplateContext {
        title: Some("Title".to_owned()),
        folder: String::new(),
        clipboard: None,
        now: fixed_now(),
        locale: TemplateLocale::En,
    };
    let rendered = render_template(
        &store,
        &config,
        "upper.MD",
        &ctx,
        &CreateNoteOptions::default(),
    )
    .unwrap();
    assert_eq!(rendered.id.as_str(), "title.md");
}

#[test]
fn malformed_template_frontmatter_is_diagnostic_and_create_errors() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/broken.md",
        "---\ntitle: [unclosed\n---\n# Body\n",
    );
    write_file(dir.path(), "templates/good.md", "# Good\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (templates, diagnostics) = list_templates_with_diagnostics(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0].name, "good");
    assert!(
        diagnostics
            .iter()
            .any(|d| d.path == "templates/broken.md" && d.message.contains("frontmatter")),
        "{diagnostics:?}"
    );
    let detail = get_template(&store, &config, "broken").unwrap();
    assert_eq!(detail.diagnostics.len(), 1);
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "Broken".to_owned(),
        path: Some(NoteId::new("broken.md").unwrap()),
        template: Some("broken".to_owned()),
        ..CreateNoteOptions::default()
    };
    let err = create_note_with_cursor_outcome(&store, &mut index, &config, &options).unwrap_err();
    assert!(
        matches!(err, MicaError::MalformedFrontmatter { .. }),
        "{err}"
    );
    assert!(!dir.path().join("broken.md").exists());
}

#[test]
fn save_template_preserves_custom_date_and_modified_fields() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "source.md",
        "---\ntitle: Source\ndate: 2020-01-01\nmodified: 2020-01-02\n---\n# Source\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let info = save_note_as_template(&store, &config, &NoteId::new("source.md").unwrap(), "saved")
        .unwrap();
    let raw = fs::read_to_string(dir.path().join(&info.path)).unwrap();
    assert!(raw.contains("date: 2020-01-01"), "{raw}");
    assert!(raw.contains("modified: 2020-01-02"), "{raw}");
}

#[test]
fn variable_boundaries_and_tz_validation() {
    assert_eq!(expand("{{date:}}"), "{{date:}}");
    assert_eq!(expand("{{date:+999999999y}}"), "2124-12-25");
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "templates/plain.md", "# {{title}}\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "Bad TZ".to_owned(),
        path: Some(NoteId::new("bad-tz.md").unwrap()),
        template: Some("plain".to_owned()),
        tz_offset_minutes: Some(14 * 60 + 1),
        ..CreateNoteOptions::default()
    };
    let err = create_note_with_cursor_outcome(&store, &mut index, &config, &options).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");
    assert!(!dir.path().join("bad-tz.md").exists());
}

#[cfg(unix)]
#[test]
fn template_symlinks_outside_and_loops_are_not_followed() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let secret = outside.path().join("secret.md");
    fs::write(&secret, "# Secret\n").unwrap();
    write_file(dir.path(), "templates/good.md", "# Good\n");
    fs::create_dir_all(dir.path().join("templates")).unwrap();
    symlink(&secret, dir.path().join("templates/link.md")).unwrap();
    symlink(
        dir.path().join("templates"),
        dir.path().join("templates/loop"),
    )
    .unwrap();
    let large = dir.path().join("templates/large.md");
    fs::write(&large, "x".repeat(1024 * 1024 + 1)).unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (templates, diagnostics) = list_templates_with_diagnostics(&store, &config).unwrap();
    assert_eq!(templates.len(), 1);
    assert_eq!(templates[0].name, "good");
    assert!(
        diagnostics
            .iter()
            .any(|d| d.path == "templates/link.md" && d.message.contains("symlink")),
        "{diagnostics:?}"
    );
    assert!(
        diagnostics
            .iter()
            .any(|d| d.path == "templates/large.md" && d.message.contains("exceeds")),
        "{diagnostics:?}"
    );
    assert!(get_template(&store, &config, "link").is_err());
    assert!(get_template(&store, &config, "loop").is_err());
    assert!(get_template(&store, &config, "large").is_err());
}

#[test]
fn delete_template_moves_to_trash_and_lists_without_it() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "templates/daily.md", "# Daily\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let report = delete_template(&store, &mut index, &config, "daily.md").unwrap();
    assert_eq!(report.entry.original_path, "templates/daily.md");
    assert!(list_templates(&store, &config).unwrap().is_empty());
    let trash = mica_core::list_trash(&store).unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0].original_path, "templates/daily.md");
}

#[test]
fn cursor_offset_uses_utf16_code_units() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "templates/emoji.md",
        "# {{title}}\n\n😀{{cursor}}tail\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let ctx = TemplateContext {
        title: Some("Emoji".to_owned()),
        folder: String::new(),
        clipboard: None,
        now: fixed_now(),
        locale: TemplateLocale::En,
    };
    let rendered = render_template(
        &store,
        &config,
        "emoji",
        &ctx,
        &CreateNoteOptions {
            path: Some(NoteId::new("emoji.md").unwrap()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    let offset = rendered.cursor_offset.unwrap();
    let tail: String = String::from_utf16(
        &rendered
            .content
            .encode_utf16()
            .skip(offset)
            .collect::<Vec<u16>>(),
    )
    .unwrap();
    assert!(tail.starts_with("tail"), "offset={offset} tail={tail}");
    assert_eq!(
        offset,
        rendered.content[..rendered.content.find("tail").unwrap()]
            .encode_utf16()
            .count()
    );
}
