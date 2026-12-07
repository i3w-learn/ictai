use serde::Serialize;

/// Errors sent to the web view as `{ kind, message }`, so the UI can tell
/// "server unreachable" (try discovery again) from "wrong server" (pin mismatch).
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// Went wrong after the request may have reached the server (e.g. no answer in time).
    #[error("{0}")]
    Network(String),
    /// Could not connect at all, so the server never got the request: safe to say it again.
    #[error("{0}")]
    Unreachable(String),
    #[error("This is not the server this device was set up with. If the server PC was reinstalled, click Change server.")]
    PinMismatch,
    #[error("{0}")]
    BadInput(String),
    #[error("{0}")]
    Storage(String),
    #[error("{0}")]
    Internal(String),
}

impl AppError {
    pub fn from_reqwest(e: reqwest::Error) -> Self {
        let chain = format!("{e:?}");
        if chain.contains("fingerprint mismatch") {
            AppError::PinMismatch
        } else if e.is_connect() {
            AppError::Unreachable(e.to_string())
        } else {
            AppError::Network(e.to_string())
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            AppError::Network(_) => "network",
            AppError::Unreachable(_) => "unreachable",
            AppError::PinMismatch => "pin-mismatch",
            AppError::BadInput(_) => "bad-input",
            AppError::Storage(_) => "storage",
            AppError::Internal(_) => "internal",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_server_that_cannot_be_reached_is_told_apart_from_one_that_did_not_answer() {
        // Nothing listens on port 1: the connection is refused, so the request was never sent.
        let e = reqwest::Client::new().get("http://127.0.0.1:1/").send().await.unwrap_err();
        assert_eq!(AppError::from_reqwest(e).kind(), "unreachable");

        // Takes the connection, then never answers: the server may have the request.
        let quiet = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", quiet.local_addr().unwrap());
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_millis(200)).build().unwrap();
        let e = client.post(url).body("x").send().await.unwrap_err();
        assert_eq!(AppError::from_reqwest(e).kind(), "network");
    }
}
