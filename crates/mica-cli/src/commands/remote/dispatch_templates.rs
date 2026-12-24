//! Remote template command handlers.

use mica_core::{TemplateDetail, TemplateInfo, TrashDeleteReport};

use super::super::output::{emit, encode_path_value};
use super::RemoteClient;
use super::helpers::reject_remote_dir;
use crate::commands::CommandError;
use crate::commands::template::{
    TemplateArgs, TemplateCommand, TemplateCopyArgs, TemplateDeleteArgs, TemplateEditArgs,
    TemplateListArgs, TemplateNewArgs, TemplateSaveArgs, TemplateShowArgs,
};

pub(super) fn template_command(
    client: &RemoteClient,
    args: TemplateArgs,
) -> Result<(), CommandError> {
    match args.command {
        TemplateCommand::List(args) => template_list(client, args),
        TemplateCommand::Show(args) => template_show(client, args),
        TemplateCommand::Save(args) => template_save(client, args),
        TemplateCommand::Delete(args) => template_delete(client, args),
        TemplateCommand::New(args) => template_new(client, args),
        TemplateCommand::Edit(args) => template_edit(client, args),
        TemplateCommand::Copy(args) => template_copy(client, args),
    }
}

fn template_list(client: &RemoteClient, args: TemplateListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template list")?;
    let templates: Vec<TemplateInfo> = client.get_json("/api/templates")?;
    if args.json {
        emit(&templates)
    } else if templates.is_empty() {
        println!("no templates");
        Ok(())
    } else {
        for info in &templates {
            println!("{}", info.name);
        }
        Ok(())
    }
}

fn template_show(client: &RemoteClient, args: TemplateShowArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template show")?;
    let path = format!("/api/templates/{}", encode_path_value(&args.name));
    let detail: TemplateDetail = client.get_json(&path)?;
    if args.json {
        emit(&detail)
    } else {
        print!("{}", detail.content);
        if !detail.content.ends_with('\n') {
            println!();
        }
        Ok(())
    }
}

fn template_save(client: &RemoteClient, args: TemplateSaveArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template save")?;
    let body = serde_json::json!({"from_note": args.note_path, "name": args.name});
    let info: TemplateInfo = client.post_json("/api/templates", &body)?;
    if args.json {
        emit(&info)
    } else {
        println!("saved template {}", info.name);
        Ok(())
    }
}

fn template_delete(client: &RemoteClient, args: TemplateDeleteArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template delete")?;
    let path = format!("/api/templates/{}", encode_path_value(&args.name));
    let report: TrashDeleteReport = client.delete_json(&path)?;
    if args.json {
        emit(&report)
    } else {
        println!("deleted template {}", args.name);
        Ok(())
    }
}

fn template_new(client: &RemoteClient, args: TemplateNewArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template new")?;
    let body = serde_json::json!({
        "name": args.name,
        "content": args.content,
        "description": args.description,
    });
    let info: TemplateInfo = client.post_json("/api/templates/new", &body)?;
    if args.json {
        emit(&info)
    } else {
        println!("created template {}", info.name);
        Ok(())
    }
}

fn template_edit(client: &RemoteClient, args: TemplateEditArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template edit")?;
    if args.content.is_some() && args.from_file.is_some() {
        return Err(CommandError::failure(
            "use either --content or --from-file, not both",
        ));
    }
    let content = if let Some(text) = args.content {
        text
    } else if let Some(path) = args.from_file {
        std::fs::read_to_string(&path).map_err(|err| {
            CommandError::failure(format!("cannot read {}: {err}", path.display()))
        })?
    } else {
        let path = format!("/api/templates/{}", encode_path_value(&args.name));
        let detail: TemplateDetail = client.get_json(&path)?;
        detail.content
    };
    let path = format!("/api/templates/{}", encode_path_value(&args.name));
    let body = serde_json::json!({"content": content, "description": args.description});
    let detail: TemplateDetail = client.request_json("PUT", &path, Some(&body))?;
    if args.json {
        emit(&detail)
    } else {
        println!("updated template {}", detail.info.name);
        Ok(())
    }
}

fn template_copy(client: &RemoteClient, args: TemplateCopyArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "template copy")?;
    let body = serde_json::json!({"from": args.from, "name": args.to});
    let info: TemplateInfo = client.post_json("/api/templates/copy", &body)?;
    if args.json {
        emit(&info)
    } else {
        println!("copied template {} -> {}", args.from, info.name);
        Ok(())
    }
}
