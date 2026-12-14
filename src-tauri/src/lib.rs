mod envparse;

use keepass::{
    Database, DatabaseKey,
    config::{DatabaseConfig, KdfConfig},
    db::{EntryId, EntryRef, GroupId, fields},
};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use uuid::Uuid;

const VAULT_FILE: &str = "vault.kdbx";
const DEV_DATA_DIR: &str = ".dev-data";
/// Folder under the user's app data (`%APPDATA%` on Windows) that holds the vault.
const DATA_DIR: &str = "Dotlock";
/// Folders earlier builds kept the vault in, newest first.
const OLD_DATA_DIRS: [&str; 2] = ["com.dotlock.app", "com.envprotector.app"];
const CLIPBOARD_CLEAR_AFTER: Duration = Duration::from_secs(30);
const SECRET_TAG: &str = "secret";
const CONFIG_TAG: &str = "config";
const DEFAULT_PROJECT: &str = "Default";
const MIN_PASSWORD_LEN: usize = 8;

struct Vault {
    db: Database,
    password: String,
    path: PathBuf,
}

#[derive(Default)]
struct AppState(Mutex<Option<Vault>>);

#[derive(Serialize)]
struct Env {
    id: String,
    name: String,
    value: String,
    project: String,
    group: String,
    secret: bool,
}

#[derive(Serialize)]
struct VaultInfo {
    path: String,
    exists: bool,
}

#[derive(Serialize)]
struct AddResult {
    envs: Vec<Env>,
    added: usize,
    updated: usize,
}

#[derive(Serialize)]
struct ParseResult {
    envs: Vec<envparse::ParsedEnv>,
    skipped: usize,
}

type CmdResult<T> = Result<T, String>;

/// Dev builds keep the vault in the project's `.dev-data/` so testing never touches the real one in app data.
fn vault_path(app: &AppHandle) -> CmdResult<PathBuf> {
    if cfg!(debug_assertions) {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(DEV_DATA_DIR);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        return Ok(dir.join(VAULT_FILE));
    }
    let data = app.path().data_dir().map_err(|e| e.to_string())?;
    let dir = data.join(DATA_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(VAULT_FILE);
    for old in OLD_DATA_DIRS {
        adopt_old_vault(&data.join(old).join(VAULT_FILE), &path)?;
    }
    Ok(path)
}

/// Copies the vault an earlier build left behind, unless there is a vault already. The old file stays as a backup.
fn adopt_old_vault(old: &Path, new: &Path) -> CmdResult<()> {
    if new.exists() || !old.exists() {
        return Ok(());
    }
    fs::copy(old, new)
        .map(drop)
        .map_err(|e| format!("Could not copy the old vault: {e}"))
}

/// Same KDF defaults as `KeePassXC`: Argon2id, 64 MiB, 10 rounds, 4 lanes. AES-256 outer cipher.
fn new_database() -> Database {
    let mut config = DatabaseConfig::default();
    config.kdf_config = KdfConfig::Argon2id {
        iterations: 10,
        memory: 64 * 1024 * 1024,
        parallelism: 4,
        version: argon2::Version::Version13,
    };
    Database::with_config(config)
}

fn key(password: &str) -> DatabaseKey {
    DatabaseKey::new().with_password(password)
}

/// Writes to a temp file first so a failed save never leaves a half-written vault.
fn save(v: &Vault) -> CmdResult<()> {
    let tmp = v.path.with_extension("kdbx.tmp");
    let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
    v.db.save(&mut file, key(&v.password))
        .map_err(|e| format!("Could not save vault: {e}"))?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&tmp, &v.path).map_err(|e| e.to_string())
}

/// Envs live at root / project / source group. A source group right under root (vaults made
/// before projects existed) belongs to the default project.
fn project_name(e: &EntryRef<'_>, root: GroupId) -> String {
    match e.parent().parent() {
        Some(p) if p.id() != root => p.name.clone(),
        _ => DEFAULT_PROJECT.to_string(),
    }
}

/// The project group holding `entry`, or None for the legacy layout described at [`project_name`].
fn project_group(db: &Database, entry: EntryId) -> Option<GroupId> {
    let gp = db.entry(entry)?.parent().parent()?.id();
    (gp != db.root().id()).then_some(gp)
}

fn list(db: &Database) -> Vec<Env> {
    let bin = db.recycle_bin().map(|g| g.id());
    let root = db.root().id();
    let mut envs: Vec<Env> = db
        .iter_all_entries()
        .filter(|e| Some(e.parent().id()) != bin)
        .filter_map(|e| {
            Some(Env {
                id: e.id().uuid().to_string(),
                name: e.get_title()?.to_string(),
                value: e.get_password().unwrap_or("").to_string(),
                project: project_name(&e, root),
                group: e.parent().name.clone(),
                secret: e.tags.iter().any(|t| t == SECRET_TAG),
            })
        })
        .collect();
    envs.sort_by(|a, b| (&a.project, &a.group, &a.name).cmp(&(&b.project, &b.group, &b.name)));
    envs
}

fn entry_ids(ids: &[String]) -> CmdResult<Vec<EntryId>> {
    ids.iter()
        .map(|s| Uuid::parse_str(s).map(EntryId::from).map_err(|e| e.to_string()))
        .collect()
}

/// Runs `f` on the unlocked vault, saves it, and returns the fresh list.
fn mutate<T>(state: &AppState, f: impl FnOnce(&mut Database) -> CmdResult<T>) -> CmdResult<(T, Vec<Env>)> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let vault = guard.as_mut().ok_or("Vault is locked")?;
    let out = f(&mut vault.db)?;
    save(vault)?;
    Ok((out, list(&vault.db)))
}

/// Returns the id of `parent`'s child group named `name` (case-insensitive), creating it if needed.
fn child_group(db: &mut Database, parent: GroupId, name: &str) -> CmdResult<GroupId> {
    let mut parent = db.group_mut(parent).ok_or("Group not found")?;
    if let Some(g) = parent.group_by_name_mut(name) {
        return Ok(g.id());
    }
    let mut g = parent.add_group();
    g.name = name.to_string();
    Ok(g.id())
}

fn required(name: &str, what: &str) -> CmdResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(format!("{what} name is empty"));
    }
    Ok(name.to_string())
}

/// Ids of the envs in `project` (case-insensitive), outside the recycle bin; an error when there are none.
fn project_envs(db: &Database, project: &str) -> CmdResult<Vec<EntryId>> {
    let root = db.root().id();
    let bin = db.recycle_bin().map(|g| g.id());
    let ids: Vec<EntryId> = db
        .iter_all_entries()
        .filter(|e| Some(e.parent().id()) != bin && project_name(e, root).eq_ignore_ascii_case(project))
        .map(|e| e.id())
        .collect();
    if ids.is_empty() {
        return Err(format!("Project {project} not found"));
    }
    Ok(ids)
}

/// Renames `old` to `new`, refusing a name another project already uses. Legacy envs of the
/// default project (see [`project_name`]) move into the renamed project's group.
fn rename_project_in(db: &mut Database, old: &str, new: &str) -> CmdResult<()> {
    let root = db.root().id();
    let ids = project_envs(db, old)?;
    let taken = project_envs(db, new).is_ok() || db.root().group_by_name(new).is_some();
    if taken && !old.eq_ignore_ascii_case(new) {
        return Err(format!("A project named {new} already exists"));
    }
    if let Some(mut g) = db.group_mut(root).ok_or("Group not found")?.group_by_name_mut(old) {
        g.name = new.to_string();
    }
    let pid = child_group(db, root, new)?;
    for id in ids {
        let entry = db.entry(id).ok_or("Entry not found")?;
        let parent = entry.parent();
        if parent.parent().map(|p| p.id()) == Some(pid) {
            continue; // already inside the renamed group
        }
        let source = if parent.id() == root {
            envparse::DEFAULT_GROUP.to_string()
        } else {
            parent.name.clone()
        };
        let gid = child_group(db, pid, &source)?;
        db.entry_mut(id)
            .ok_or("Entry not found")?
            .move_to(gid)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Deletes every env of `project` and its group, returning how many envs went.
/// Legacy envs (source group right under root) belong to the default project, see [`project_name`].
fn remove_project(db: &mut Database, project: &str) -> CmdResult<usize> {
    let root = db.root().id();
    let ids = project_envs(db, project)?;
    for &id in &ids {
        db.entry_mut(id).ok_or("Entry not found")?.remove();
    }
    let mut root_group = db.group_mut(root).ok_or("Group not found")?;
    if let Some(g) = root_group.group_by_name_mut(project) {
        g.remove();
    }
    Ok(ids.len())
}

/// Adds envs to `project`. A name already in that project gets the new value; the old one stays in its history.
fn import(db: &mut Database, parsed: Vec<envparse::ParsedEnv>, project: &str) -> CmdResult<(usize, usize)> {
    let root = db.root().id();
    let pid = child_group(db, root, project)?;
    let (mut added, mut updated) = (0, 0);
    for env in parsed {
        let existing = db
            .iter_all_entries()
            .find(|e| e.get_title() == Some(env.name.as_str()) && project_name(e, root).eq_ignore_ascii_case(project))
            .map(|e| {
                let same_kind = e.tags.iter().any(|t| t == SECRET_TAG) == env.secret;
                (e.id(), same_kind && e.get_password() == Some(env.value.as_str()))
            });
        let id = match existing {
            Some((_, true)) => continue,
            Some((id, false)) => {
                let mut entry = db.entry_mut(id).ok_or("Entry vanished")?;
                entry.track_changes().set_protected(fields::PASSWORD, env.value);
                updated += 1;
                id
            }
            None => {
                let gid = child_group(db, pid, envparse::source_of(&env.name, &env.value))?;
                let mut group = db.group_mut(gid).ok_or("Group vanished")?;
                let mut entry = group.add_entry();
                entry.set_unprotected(fields::TITLE, env.name);
                entry.set_protected(fields::PASSWORD, env.value);
                added += 1;
                entry.id()
            }
        };
        // keep any tags the user set in KeePassXC, replace only ours
        let mut entry = db.entry_mut(id).ok_or("Entry vanished")?;
        entry.tags.retain(|t| t != SECRET_TAG && t != CONFIG_TAG);
        entry
            .tags
            .push((if env.secret { SECRET_TAG } else { CONFIG_TAG }).to_string());
    }
    Ok((added, updated))
}

#[tauri::command]
fn vault_info(app: AppHandle) -> CmdResult<VaultInfo> {
    let path = vault_path(&app)?;
    Ok(VaultInfo {
        exists: path.exists(),
        path: path.display().to_string(),
    })
}

/// Opens the vault, or creates it when the file does not exist yet.
#[tauri::command]
async fn unlock(app: AppHandle, state: State<'_, AppState>, password: String) -> CmdResult<Vec<Env>> {
    let path = vault_path(&app)?;
    let vault = if path.exists() {
        let mut file = fs::File::open(&path).map_err(|e| e.to_string())?;
        let db = Database::open(&mut file, key(&password)).map_err(|_| "Wrong password or damaged vault file")?;
        Vault { db, password, path }
    } else {
        if password.chars().count() < MIN_PASSWORD_LEN {
            return Err(format!("Use at least {MIN_PASSWORD_LEN} characters"));
        }
        let vault = Vault {
            db: new_database(),
            password,
            path,
        };
        save(&vault)?;
        vault
    };
    let envs = list(&vault.db);
    *state.0.lock().map_err(|e| e.to_string())? = Some(vault);
    Ok(envs)
}

#[tauri::command]
fn lock(state: State<'_, AppState>) -> CmdResult<()> {
    *state.0.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
async fn add_envs(state: State<'_, AppState>, envs: Vec<envparse::ParsedEnv>, project: String) -> CmdResult<AddResult> {
    let project = required(&project, "Project")?;
    if let Some(bad) = envs.iter().find(|e| !envparse::is_valid_name(&e.name)) {
        return Err(format!(
            "\"{}\" is not a valid name: use letters, digits and _",
            bad.name
        ));
    }
    let ((added, updated), envs) = mutate(&state, |db| import(db, envs, &project))?;
    Ok(AddResult { envs, added, updated })
}

/// Guesses secret vs config for a row the user typed by hand.
#[tauri::command]
fn classify_env(name: String, value: String) -> bool {
    envparse::is_secret(&name, &value)
}

/// Splits pasted `.env` text into pairs for the add form to show before anything is saved.
#[tauri::command]
fn parse_env(text: String) -> ParseResult {
    let (envs, skipped) = envparse::parse(&text);
    ParseResult { envs, skipped }
}

#[tauri::command]
async fn delete_envs(state: State<'_, AppState>, ids: Vec<String>) -> CmdResult<Vec<Env>> {
    let ids = entry_ids(&ids)?;
    Ok(mutate(&state, |db| {
        for id in ids {
            db.entry_mut(id).ok_or("Entry not found")?.remove();
        }
        Ok(())
    })?
    .1)
}

#[tauri::command]
async fn delete_project(state: State<'_, AppState>, project: String) -> CmdResult<Vec<Env>> {
    let project = required(&project, "Project")?;
    Ok(mutate(&state, |db| remove_project(db, &project))?.1)
}

#[tauri::command]
async fn rename_project(state: State<'_, AppState>, project: String, name: String) -> CmdResult<Vec<Env>> {
    let name = required(&name, "Project")?;
    Ok(mutate(&state, |db| rename_project_in(db, &project, &name))?.1)
}

#[tauri::command]
async fn move_envs(state: State<'_, AppState>, ids: Vec<String>, group: String) -> CmdResult<Vec<Env>> {
    let ids = entry_ids(&ids)?;
    let group = required(&group, "Group")?;
    Ok(mutate(&state, |db| {
        let root = db.root().id();
        for id in ids {
            // each env moves within its own project
            let pid = match project_group(db, id) {
                Some(pid) => pid,
                None => child_group(db, root, DEFAULT_PROJECT)?,
            };
            let gid = child_group(db, pid, &group)?;
            db.entry_mut(id)
                .ok_or("Entry not found")?
                .move_to(gid)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })?
    .1)
}

/// Copies text and wipes it after a while, unless the user copied something else since.
#[tauri::command]
fn copy_text(app: AppHandle, text: String) -> CmdResult<()> {
    app.clipboard().write_text(text.clone()).map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        std::thread::sleep(CLIPBOARD_CLEAR_AFTER);
        if app.clipboard().read_text().ok().as_deref() == Some(text.as_str())
            && let Err(e) = app.clipboard().write_text(String::new())
        {
            eprintln!("could not clear clipboard: {e}");
        }
    });
    Ok(())
}

/// Starts the app.
///
/// # Panics
///
/// When the Tauri runtime fails to start; there is no caller left to report it to.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[expect(clippy::expect_used, reason = "startup failure has nowhere else to go")]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            vault_info,
            unlock,
            lock,
            add_envs,
            delete_envs,
            delete_project,
            rename_project,
            move_envs,
            copy_text,
            parse_env,
            classify_env
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_survives_save_and_rejects_wrong_password() {
        let path = std::env::temp_dir().join(format!("dotlock-test-{}.kdbx", Uuid::new_v4()));
        let mut vault = Vault {
            db: new_database(),
            password: "correct horse".into(),
            path: path.clone(),
        };
        import(&mut vault.db, envparse::parse("SUPABASE_KEY=s3cr3t").0, "shop").unwrap();
        save(&vault).unwrap();

        let reopened = Database::open(&mut fs::File::open(&path).unwrap(), key("correct horse")).unwrap();
        let envs = list(&reopened);
        assert_eq!(envs.len(), 1);
        assert_eq!(
            (envs[0].name.as_str(), envs[0].value.as_str()),
            ("SUPABASE_KEY", "s3cr3t")
        );
        assert_eq!((envs[0].project.as_str(), envs[0].group.as_str()), ("shop", "Supabase"));
        assert!(envs[0].secret);
        assert!(matches!(reopened.config.kdf_config, KdfConfig::Argon2id { .. }));

        assert!(Database::open(&mut fs::File::open(&path).unwrap(), key("wrong")).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn old_vault_is_copied_once_and_kept() {
        let dir = std::env::temp_dir().join(format!("dotlock-adopt-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let (old, new) = (dir.join("old.kdbx"), dir.join("new.kdbx"));

        adopt_old_vault(&old, &new).unwrap(); // nothing to copy
        assert!(!new.exists());

        fs::write(&old, "first").unwrap();
        adopt_old_vault(&old, &new).unwrap();
        fs::write(&old, "second").unwrap();
        adopt_old_vault(&old, &new).unwrap(); // never overwrites an existing vault
        assert_eq!(fs::read_to_string(&new).unwrap(), "first");
        assert!(old.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn remove_project_deletes_only_that_project() {
        let mut db = new_database();
        import(&mut db, envparse::parse("SUPABASE_URL=a\nPORT=1").0, "shop").unwrap();
        import(&mut db, envparse::parse("PORT=2").0, "blog").unwrap();

        assert_eq!(remove_project(&mut db, "Shop").unwrap(), 2);
        let left: Vec<_> = list(&db).into_iter().map(|e| (e.project, e.name)).collect();
        assert_eq!(left, [("blog".to_string(), "PORT".to_string())]);
        assert!(db.root().group_by_name("shop").is_none());
        assert!(remove_project(&mut db, "shop").is_err());
    }

    #[test]
    fn rename_project_keeps_envs_and_refuses_taken_names() {
        let mut db = new_database();
        import(&mut db, envparse::parse("SUPABASE_URL=a\nPORT=1").0, "shop").unwrap();
        import(&mut db, envparse::parse("PORT=2").0, "blog").unwrap();

        rename_project_in(&mut db, "shop", "store").unwrap();
        let projects = |db: &Database| {
            list(db)
                .into_iter()
                .map(|e| (e.project, e.group, e.name))
                .collect::<Vec<_>>()
        };
        let own = |p: &str, g: &str, n: &str| (p.to_string(), g.to_string(), n.to_string());
        assert_eq!(
            projects(&db),
            [
                own("blog", "General", "PORT"),
                own("store", "General", "PORT"),
                own("store", "Supabase", "SUPABASE_URL")
            ]
        );
        assert!(db.root().group_by_name("shop").is_none());

        assert!(rename_project_in(&mut db, "store", "Blog").is_err());
        assert!(rename_project_in(&mut db, "gone", "x").is_err());
        rename_project_in(&mut db, "blog", "Blog").unwrap(); // case-only change is fine
        assert_eq!(list(&db)[0].project, "Blog");
    }

    #[test]
    fn legacy_default_project_can_be_renamed() {
        let mut db = new_database();
        let root = db.root().id();
        let gid = child_group(&mut db, root, "Redis").unwrap();
        let mut group = db.group_mut(gid).unwrap();
        group.add_entry().set_unprotected(fields::TITLE, "REDIS_URL");
        assert_eq!(list(&db)[0].project, DEFAULT_PROJECT);

        rename_project_in(&mut db, DEFAULT_PROJECT, "cache").unwrap();
        let env = &list(&db)[0];
        assert_eq!((env.project.as_str(), env.group.as_str()), ("cache", "Redis"));
    }

    #[test]
    fn same_name_is_separate_per_project() {
        let mut db = new_database();
        let parse = |t| envparse::parse(t).0;
        assert_eq!(
            import(&mut db, parse("DATABASE_URL=a\nPORT=1"), "shop").unwrap(),
            (2, 0)
        );
        assert_eq!(import(&mut db, parse("DATABASE_URL=b"), "blog").unwrap(), (1, 0));
        // same project, case-insensitive: updates instead of duplicating
        assert_eq!(
            import(&mut db, parse("DATABASE_URL=c\nPORT=1"), "Shop").unwrap(),
            (0, 1)
        );

        let found: Vec<_> = list(&db).into_iter().map(|e| (e.project, e.name, e.value)).collect();
        // flipping only the kind counts as an update and replaces the kind tag
        let mut url = parse("DATABASE_URL=b");
        url[0].secret = true;
        assert_eq!(import(&mut db, url, "blog").unwrap(), (0, 1));
        let blog = list(&db).into_iter().find(|e| e.project == "blog").unwrap();
        assert!(blog.secret);
        let want = [
            ("blog", "DATABASE_URL", "b"),
            ("shop", "DATABASE_URL", "c"),
            ("shop", "PORT", "1"),
        ];
        assert_eq!(
            found,
            want.map(|(p, n, v)| (p.to_string(), n.to_string(), v.to_string()))
        );
    }
}
