//! XChaCha20-Poly1305 par bloc, exporté en fonctions WASM brutes (sans wasm-bindgen).
//!
//! Le JavaScript copie le bloc dans la mémoire du module, appelle `nd_seal` ou `nd_open` qui
//! travaillent sur place, puis recopie le résultat. La clé est fournie brute (32 octets) et
//! effacée par `nd_clear_key`. Aucune dérivation de clé ici.

use chacha20poly1305::aead::{AeadInPlace, KeyInit};
use chacha20poly1305::{Tag, XChaCha20Poly1305, XNonce};
use core::cell::RefCell;
use zeroize::Zeroize;

thread_local! {
    static CIPHER: RefCell<Option<XChaCha20Poly1305>> = const { RefCell::new(None) };
}

/// Réserve `len` octets dans la mémoire du module.
#[no_mangle]
pub extern "C" fn nd_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

/// Libère une zone rendue par `nd_alloc` avec la même longueur.
///
/// # Safety
/// `ptr` doit venir de `nd_alloc(len)` et ne plus être utilisé ensuite.
#[no_mangle]
pub unsafe extern "C" fn nd_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// Pose la clé (32 octets à `key`).
///
/// # Safety
/// `key` doit pointer sur 32 octets lisibles.
#[no_mangle]
pub unsafe extern "C" fn nd_set_key(key: *const u8) {
    let mut k = [0u8; 32];
    k.copy_from_slice(core::slice::from_raw_parts(key, 32));
    let c = XChaCha20Poly1305::new((&k).into());
    k.zeroize();
    CIPHER.with(|cell| *cell.borrow_mut() = Some(c));
}

/// Retire la clé. Le chiffre de RustCrypto efface sa copie de la clé à sa destruction (ZeroizeOnDrop).
#[no_mangle]
pub extern "C" fn nd_clear_key() {
    CIPHER.with(|cell| *cell.borrow_mut() = None);
}

/// Chiffre `buf[..len]` sur place ; écrit l'étiquette (16 octets) en `tag`. 0 si réussi.
///
/// # Safety
/// Les pointeurs doivent désigner des zones valides : `buf` (len), `nonce` (24), `aad` (aad_len), `tag` (16).
#[no_mangle]
pub unsafe extern "C" fn nd_seal(buf: *mut u8, len: usize, nonce: *const u8, aad: *const u8, aad_len: usize, tag: *mut u8) -> i32 {
    CIPHER.with(|cell| {
        let guard = cell.borrow();
        let Some(c) = guard.as_ref() else { return 2 };
        let data = core::slice::from_raw_parts_mut(buf, len);
        let n = XNonce::from_slice(core::slice::from_raw_parts(nonce, 24));
        match c.encrypt_in_place_detached(n, core::slice::from_raw_parts(aad, aad_len), data) {
            Ok(t) => {
                core::slice::from_raw_parts_mut(tag, 16).copy_from_slice(&t);
                0
            }
            Err(_) => 1,
        }
    })
}

/// Déchiffre `buf[..len]` sur place si l'étiquette est valide. 0 si réussi ; sinon le tampon est inchangé.
///
/// # Safety
/// Mêmes conditions que `nd_seal`.
#[no_mangle]
pub unsafe extern "C" fn nd_open(buf: *mut u8, len: usize, nonce: *const u8, aad: *const u8, aad_len: usize, tag: *const u8) -> i32 {
    CIPHER.with(|cell| {
        let guard = cell.borrow();
        let Some(c) = guard.as_ref() else { return 2 };
        let data = core::slice::from_raw_parts_mut(buf, len);
        let n = XNonce::from_slice(core::slice::from_raw_parts(nonce, 24));
        let t = Tag::from_slice(core::slice::from_raw_parts(tag, 16));
        match c.decrypt_in_place_detached(n, core::slice::from_raw_parts(aad, aad_len), data, t) {
            Ok(()) => 0,
            Err(_) => 1,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aller_retour_et_refus() {
        let key = [7u8; 32];
        let nonce = [1u8; 24];
        let aad = b"aad";
        unsafe { nd_set_key(key.as_ptr()) };
        let plain = b"+999649662258 bonjour".to_vec();
        let mut buf = plain.clone();
        let mut tag = [0u8; 16];
        assert_eq!(unsafe { nd_seal(buf.as_mut_ptr(), buf.len(), nonce.as_ptr(), aad.as_ptr(), aad.len(), tag.as_mut_ptr()) }, 0);
        assert_ne!(buf, plain);
        let mut bad = buf.clone();
        bad[0] ^= 1;
        assert_eq!(unsafe { nd_open(bad.as_mut_ptr(), bad.len(), nonce.as_ptr(), aad.as_ptr(), aad.len(), tag.as_ptr()) }, 1);
        assert_eq!(unsafe { nd_open(buf.as_mut_ptr(), buf.len(), nonce.as_ptr(), b"autre".as_ptr(), 5, tag.as_ptr()) }, 1);
        assert_eq!(unsafe { nd_open(buf.as_mut_ptr(), buf.len(), nonce.as_ptr(), aad.as_ptr(), aad.len(), tag.as_ptr()) }, 0);
        assert_eq!(buf, plain);
        nd_clear_key();
        assert_eq!(unsafe { nd_open(buf.as_mut_ptr(), buf.len(), nonce.as_ptr(), aad.as_ptr(), aad.len(), tag.as_ptr()) }, 2);
    }
}
