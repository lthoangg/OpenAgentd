//! Name resolution for the `web` tool's fetch that only returns public addresses.
//!
//! `validate_destination` checks the name before a request, but the HTTP
//! client would then resolve it again and a hostile DNS server can answer
//! differently the second time (DNS rebinding). The client therefore resolves
//! through [`GlobalOnly`], so the address that was checked is the one used.
//!
//! Limit: behind an HTTP proxy (environment or system) the proxy resolves the
//! name, this resolver is never asked, and only the earlier check applies.

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use std::io;
use std::net::{IpAddr, SocketAddr};

pub(super) fn is_global(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_broadcast()
                || v.is_documentation()
                || v.is_unspecified()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (o[1] & 0xfe) == 18)
                || o[0] >= 240)
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            if let Some(m) = v.to_ipv4_mapped() {
                return is_global(IpAddr::V4(m));
            }
            // 6to4 (2002::/16) and NAT64 (64:ff9b::/96) carry an IPv4 address.
            let embedded = |hi: u16, lo: u16| IpAddr::from([(hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8]);
            if s[0] == 0x2002 {
                return is_global(embedded(s[1], s[2]));
            }
            if s[0] == 0x64 && s[1] == 0xff9b && s[2..6].iter().all(|x| *x == 0) {
                return is_global(embedded(s[6], s[7]));
            }
            !(v.is_loopback() || v.is_unspecified() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80 || s[0] == 0x2001 && s[1] == 0xdb8 || s[0] == 0x100 && s[1] == 0)
        }
    }
}

/// The addresses a fetch may connect to: all of them, or an error when any is
/// not public (unless the user allows the private network).
pub(super) fn global_only(addrs: Vec<SocketAddr>, allow_private: bool) -> io::Result<Vec<SocketAddr>> {
    if !allow_private {
        if let Some(a) = addrs.iter().find(|a| !is_global(a.ip())) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("the destination resolves to a non-public address ({})", a.ip())));
        }
    }
    Ok(addrs)
}

/// The system resolver.
pub(super) struct System;

impl Resolve for System {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addrs = tokio::net::lookup_host((name.as_str(), 0)).await?;
            Ok(Box::new(addrs.collect::<Vec<_>>().into_iter()) as Addrs)
        })
    }
}

/// Wraps a resolver and applies [`global_only`] to its answer.
pub(super) struct GlobalOnly<R>(pub R);

impl<R: Resolve> Resolve for GlobalOnly<R> {
    fn resolve(&self, name: Name) -> Resolving {
        let inner = self.0.resolve(name);
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = inner.await?.collect();
            let allowed = global_only(addrs, appv3_core::settings().web_fetch_allow_private_network)?;
            Ok(Box::new(allowed.into_iter()) as Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        SocketAddr::new(s.parse().unwrap(), 80)
    }

    #[test]
    fn addresses_that_embed_a_private_ipv4_are_not_public() {
        assert!(!is_global("2002:7f00:1::1".parse().unwrap()), "6to4 of 127.0.0.1");
        assert!(!is_global("2002:0a00:1::".parse().unwrap()), "6to4 of 10.0.0.1");
        assert!(!is_global("64:ff9b::7f00:1".parse().unwrap()), "NAT64 of 127.0.0.1");
        assert!(!is_global("64:ff9b::a9fe:a9fe".parse().unwrap()), "NAT64 of 169.254.169.254");
        assert!(is_global("2002:0808:0808::1".parse().unwrap()), "6to4 of 8.8.8.8");
        assert!(is_global("64:ff9b::808:808".parse().unwrap()), "NAT64 of 8.8.8.8");
    }

    #[test]
    fn one_private_answer_refuses_the_whole_lookup() {
        assert!(global_only(vec![addr("8.8.8.8"), addr("127.0.0.1")], false).is_err());
        assert_eq!(global_only(vec![addr("8.8.8.8")], false).unwrap(), vec![addr("8.8.8.8")]);
        assert_eq!(global_only(vec![addr("127.0.0.1")], true).unwrap(), vec![addr("127.0.0.1")]);
    }

    /// The fetch client connects only to what its resolver returns, so a name
    /// that rebinds to a local address between the check and the connect is
    /// refused without a connection.
    #[tokio::test]
    async fn a_name_that_resolves_to_a_local_address_is_never_connected_to() {
        struct Rebinding(SocketAddr);
        impl Resolve for Rebinding {
            fn resolve(&self, _: Name) -> Resolving {
                let a = self.0;
                Box::pin(async move { Ok(Box::new(vec![a].into_iter()) as Addrs) })
            }
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = listener.local_addr().unwrap();
        let client =
            reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_millis(500)).dns_resolver(std::sync::Arc::new(GlobalOnly(Rebinding(local)))).build().unwrap();
        let url = format!("http://rebind.test:{}/", local.port());
        assert!(client.get(url).send().await.is_err());
        let accepted = tokio::time::timeout(std::time::Duration::from_millis(100), listener.accept()).await;
        assert!(accepted.is_err(), "the client connected to a local address");
    }
}
