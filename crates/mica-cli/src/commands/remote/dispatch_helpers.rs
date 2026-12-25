//! Helper functions for remote command dispatch.

use std::path::PathBuf;

use mica_core::{IndexStatus, SyncReport};
use serde_json::Value;

use super::RemoteClient;
use crate::commands::CommandError;
use crate::commands::index::IndexArgs;

pub(super) fn reject_remote_dir(dir: Option<&PathBuf>, command: &str) -> Result<(), CommandError> {
    if let Some(dir) = dir {
        return Err(CommandError::failure(format!(
            "{command}: local directory argument `{}` is not supported in remote mode; \
             omit DIR when using --server/MICA_SERVER",
            dir.display()
        )));
    }
    Ok(())
}

pub(super) fn index_command(client: &RemoteClient, args: IndexArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "index")?;
    if args.rebuild {
        let report: SyncReport =
            client.request_json::<(), SyncReport>("POST", "/api/reindex", None)?;
        crate::commands::print_sync_report(&report);
        Ok(())
    } else {
        let status: IndexStatus = client.get_json("/api/index")?;
        println!(
            "index: notes={} last_rebuilt_at={} rebuilding={} needs_rebuild={}",
            status.note_count, status.last_rebuilt_at, status.rebuilding, status.needs_rebuild
        );
        Ok(())
    }
}

pub(super) fn local_note_shape(created: &Value) -> Value {
    let mut out = serde_json::Map::new();
    let path = created
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = created
        .get("id")
        .cloned()
        .unwrap_or_else(|| Value::String(path.to_owned()));
    out.insert("id".to_owned(), id);
    out.insert(
        "title".to_owned(),
        created
            .get("title")
            .cloned()
            .unwrap_or_else(|| Value::String(String::new())),
    );
    out.insert(
        "frontmatter_format".to_owned(),
        created
            .get("frontmatter_format")
            .cloned()
            .unwrap_or_else(|| Value::String(String::new())),
    );
    for key in ["tags", "aliases"] {
        out.insert(
            key.to_owned(),
            created
                .get(key)
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new())),
        );
    }
    out.insert(
        "favorite".to_owned(),
        created
            .get("favorite")
            .cloned()
            .unwrap_or(Value::Bool(false)),
    );
    for key in ["created", "updated", "cover", "icon"] {
        out.insert(
            key.to_owned(),
            created.get(key).cloned().unwrap_or(Value::Null),
        );
    }
    out.insert(
        "extra".to_owned(),
        created
            .get("extra")
            .cloned()
            .unwrap_or_else(|| Value::Object(Default::default())),
    );
    for key in ["cursor_offset", "index_warning", "warning"] {
        if let Some(value) = created.get(key) {
            out.insert(key.to_owned(), value.clone());
        }
    }
    Value::Object(out)
}
