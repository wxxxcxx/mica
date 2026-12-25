//! Partial configuration patches accepted by `PUT /api/config` and `mica config set`.

use serde::{Deserialize, Serialize};

use super::TokenizerKind;

/// Partial config update accepted by `PUT /api/config`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultConfigPatch {
    pub timezone: Option<String>,
    pub locale: Option<String>,
    pub frontmatter_format: Option<String>,
    pub ignore: Option<Vec<String>>,
    pub search: Option<SearchConfigPatch>,
    pub naming: Option<NamingConfigPatch>,
    pub attachments: Option<AttachmentsConfigPatch>,
    pub templates: Option<TemplatesConfigPatch>,
    pub inbox: Option<InboxConfigPatch>,
    pub history: Option<HistoryConfigPatch>,
}

/// Partial `[search]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchConfigPatch {
    pub tokenizer: Option<TokenizerKind>,
    pub aliases: Option<bool>,
    pub tags: Option<bool>,
    pub attachments: Option<bool>,
}

/// Partial `[naming]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamingConfigPatch {
    pub template: Option<String>,
}

/// Partial `[attachments]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttachmentsConfigPatch {
    /// Legacy key `dir` is accepted as an alias on read.
    #[serde(alias = "dir")]
    pub directory: Option<String>,
    pub paste_image: Option<bool>,
}

/// Partial `[templates]` patch. Templates are fixed at `.mica/templates`;
/// patching any other directory is rejected.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplatesConfigPatch {
    #[serde(alias = "dir")]
    pub directory: Option<String>,
}

/// Partial `[inbox]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InboxConfigPatch {
    pub directory: Option<String>,
}

/// Partial `[history]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryConfigPatch {
    pub remote: Option<String>,
    pub auto_push: Option<bool>,
    pub auto_commit: Option<bool>,
}
