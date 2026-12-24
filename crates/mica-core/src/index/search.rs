//! In-RAM Tantivy BM25 search index.

use std::sync::{Mutex, MutexGuard};

use tantivy::collector::TopDocs;
use tantivy::query::QueryParser;
use tantivy::schema::{
    Field, IndexRecordOption, STORED, STRING, Schema, TantivyDocument, TextFieldIndexing,
    TextOptions, Value,
};
use tantivy::{Index, IndexReader, IndexWriter, Term, doc};

use crate::config::TokenizerKind;
use crate::error::MicaError;
use crate::model::NoteId;

use super::tantivy_tokenizer::{MEMORY_TOKENIZER_NAME, analyzer_for};

const WRITER_MEMORY_BUDGET: usize = 15_000_000;

#[derive(Clone, Copy)]
struct Fields {
    note_id: Field,
    title: Field,
    body: Field,
}

/// Tantivy index kept entirely in memory.
pub(crate) struct SearchIndex {
    index: Index,
    reader: IndexReader,
    writer: Mutex<IndexWriter>,
    fields: Fields,
}

impl SearchIndex {
    /// Create an empty in-RAM index configured with `tokenizer`.
    pub(crate) fn new(tokenizer: TokenizerKind) -> Result<Self, MicaError> {
        let mut schema_builder = Schema::builder();
        let note_id = schema_builder.add_text_field("note_id", STRING | STORED);
        let text_options = TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer(MEMORY_TOKENIZER_NAME)
                .set_index_option(IndexRecordOption::WithFreqsAndPositions),
        );
        let title = schema_builder.add_text_field("title", text_options.clone());
        let body = schema_builder.add_text_field("body", text_options);
        let schema = schema_builder.build();

        let index = Index::create_in_ram(schema);
        index
            .tokenizers()
            .register(MEMORY_TOKENIZER_NAME, analyzer_for(tokenizer));
        let reader = index.reader().map_err(index_error)?;
        let writer = index
            .writer_with_num_threads(1, WRITER_MEMORY_BUDGET)
            .map_err(index_error)?;
        Ok(Self {
            index,
            reader,
            writer: Mutex::new(writer),
            fields: Fields {
                note_id,
                title,
                body,
            },
        })
    }

    /// Build a fresh index from `(note_id, title, plain_body)` documents.
    pub(crate) fn build_batch(
        tokenizer: TokenizerKind,
        docs: &[(NoteId, String, String)],
    ) -> Result<Self, MicaError> {
        let search = Self::new(tokenizer)?;
        {
            let mut writer = search.lock_writer()?;
            for (id, title, body) in docs {
                add_document(&writer, &search.fields, id, title, body)?;
            }
            writer.commit().map_err(index_error)?;
        }
        search.reader.reload().map_err(index_error)?;
        Ok(search)
    }

    /// Replace or insert one note document.
    pub(crate) fn upsert(
        &self,
        id: &NoteId,
        title: &str,
        plain_body: &str,
    ) -> Result<(), MicaError> {
        {
            let mut writer = self.lock_writer()?;
            writer.delete_term(Term::from_field_text(self.fields.note_id, id.as_str()));
            add_document(&writer, &self.fields, id, title, plain_body)?;
            writer.commit().map_err(index_error)?;
        }
        self.reader.reload().map_err(index_error)?;
        Ok(())
    }

    /// Remove one note document.
    pub(crate) fn remove(&self, id: &NoteId) -> Result<(), MicaError> {
        {
            let mut writer = self.lock_writer()?;
            writer.delete_term(Term::from_field_text(self.fields.note_id, id.as_str()));
            writer.commit().map_err(index_error)?;
        }
        self.reader.reload().map_err(index_error)?;
        Ok(())
    }

    /// Run a BM25 query over `title` (boosted 2x) and `body`.
    pub(crate) fn search(
        &self,
        raw_query: &str,
        limit: usize,
    ) -> Result<Vec<(NoteId, f64)>, MicaError> {
        if raw_query.trim().is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let mut parser =
            QueryParser::for_index(&self.index, vec![self.fields.title, self.fields.body]);
        parser.set_field_boost(self.fields.title, 2.0);
        let (query, _errors) = parser.parse_query_lenient(raw_query);
        let searcher = self.reader.searcher();
        let top_docs = searcher
            .search(&query, &TopDocs::with_limit(limit))
            .map_err(index_error)?;
        let mut results = Vec::with_capacity(top_docs.len());
        for (score, address) in top_docs {
            let document: TantivyDocument = searcher.doc(address).map_err(index_error)?;
            let Some(raw_id) = document
                .get_first(self.fields.note_id)
                .and_then(|value| value.as_str())
            else {
                continue;
            };
            results.push((NoteId::new(raw_id)?, f64::from(score)));
        }
        Ok(results)
    }

    fn lock_writer(&self) -> Result<MutexGuard<'_, IndexWriter>, MicaError> {
        self.writer
            .lock()
            .map_err(|_| MicaError::Index("search writer lock poisoned".to_owned()))
    }
}

fn add_document(
    writer: &IndexWriter,
    fields: &Fields,
    id: &NoteId,
    title: &str,
    body: &str,
) -> Result<(), MicaError> {
    writer
        .add_document(doc!(
            fields.note_id => id.as_str(),
            fields.title => title,
            fields.body => body,
        ))
        .map_err(index_error)?;
    Ok(())
}

fn index_error(err: impl std::fmt::Display) -> MicaError {
    MicaError::Index(err.to_string())
}
