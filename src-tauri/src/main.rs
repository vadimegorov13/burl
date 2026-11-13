// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // git and ssh run this same binary to ask for passwords (see askpass.rs).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|a| a == "--askpass").unwrap_or(false) {
        std::process::exit(burl_lib::askpass::client(&args[2..]));
    }
    burl_lib::run();
}
