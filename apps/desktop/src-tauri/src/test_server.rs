//! A web server for tests that gives prepared answers and reports what it was asked.

use serde_json::Value;
use std::{io::{Read, Write}, net::TcpListener, sync::mpsc, thread};

pub struct Request {
  /// The request line and headers.
  pub head: String,
  pub body: Value,
}

impl Request {
  pub fn path(&self) -> &str {
    self.head.split(' ').nth(1).unwrap_or_default()
  }
}

/// Gives one answer per request, in turn, and returns the server's address.
pub fn serve(answers: Vec<(&'static str, Value)>) -> (String, mpsc::Receiver<Request>) {
  let listener = TcpListener::bind("127.0.0.1:0").unwrap();
  let base = format!("http://{}", listener.local_addr().unwrap());
  let (seen, requests) = mpsc::channel();
  thread::spawn(move || {
    for (status, answer) in answers {
      let (mut stream, _) = listener.accept().unwrap();
      let (mut raw, mut chunk) = (Vec::new(), [0u8; 4096]);
      let (head, body) = loop {
        let n = stream.read(&mut chunk).unwrap();
        raw.extend_from_slice(&chunk[..n]);
        let text = String::from_utf8_lossy(&raw).into_owned();
        let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
        let length = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ")?.parse().ok()).unwrap_or(0);
        if body.len() >= length { break (head.to_string(), body.to_string()) }
      };
      // Reported before the answer goes out, so a test that has its answer can count on it.
      let _ = seen.send(Request { head, body: serde_json::from_str(&body).unwrap_or_default() });
      let answer = answer.to_string();
      write!(stream, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len()).unwrap();
    }
  });
  (base, requests)
}
