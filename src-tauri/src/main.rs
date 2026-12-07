#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--mcp") {
        budingcat_lib::run_mcp_stdio();
        return;
    }
    if args.iter().any(|a| a == "--hook") {
        budingcat_lib::run_hook_cli(&args);
        return;
    }
    if let Some(action) = budingcat_lib::parse_admin_autostart_cli_action(&args) {
        let code = budingcat_lib::run_admin_autostart_cli(action);
        std::process::exit(code);
    }
    budingcat_lib::run();
}
