// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // git and ssh run this same binary to ask for passwords (see askpass.rs).
    let args: Vec<String> = std::env::args().collect();
    if let Some(prompt) = burl_lib::askpass::invoked_as_askpass(&args) {
        std::process::exit(burl_lib::askpass::client(&prompt));
    }
    burl_lib::run();
}
