use super::*;
use soroban_sdk::{testutils::Address as _, Env};

// Grumpkin is y^2 = x^3 - 17. The point (1, sqrt(-16)) is on it.
fn point(e: &Env) -> BytesN<64> {
    let mut bytes = [0u8; 64];
    bytes[31] = 1;
    // sqrt(-16) mod the BN254 scalar field prime, big endian.
    let y: [u8; 32] = [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0xcf, 0x13, 0x5e, 0x75, 0x06, 0xa4, 0x5d,
        0x63, 0x2d, 0x27, 0x0d, 0x45, 0xf1, 0x18, 0x12, 0x94, 0x83, 0x3f, 0xc4, 0x8d, 0x82, 0x3f,
        0x27, 0x2c,
    ];
    bytes[32..].copy_from_slice(&y);
    BytesN::from_array(e, &bytes)
}

fn setup<'a>() -> (Env, RegistryClient<'a>) {
    let e = Env::default();
    e.mock_all_auths();
    let id = e.register(Registry, ());
    (e.clone(), RegistryClient::new(&e, &id))
}

#[test]
fn anyone_enrolls_and_numbers_count_up() {
    let (e, reg) = setup();
    let a = Address::generate(&e);
    let b = Address::generate(&e);
    assert_eq!(reg.count(), 0);
    assert_eq!(
        reg.enroll(&a, &String::from_str(&e, "Accountant"), &point(&e)),
        0
    );
    assert_eq!(
        reg.enroll(&b, &String::from_str(&e, "Tax adviser"), &point(&e)),
        1
    );
    assert_eq!(reg.count(), 2);
    assert_eq!(reg.get_key(&1), point(&e));
    let v = reg.viewer(&0);
    assert_eq!((v.owner, v.name), (a, String::from_str(&e, "Accountant")));
}

#[test]
fn a_point_off_the_curve_is_refused() {
    let (e, reg) = setup();
    let bad = BytesN::from_array(&e, &[7u8; 64]);
    let r = reg.try_enroll(&Address::generate(&e), &String::from_str(&e, "x"), &bad);
    assert!(r.is_err());
    assert_eq!(reg.count(), 0);
}

#[test]
fn the_identity_point_is_refused() {
    let (e, reg) = setup();
    let zero = BytesN::from_array(&e, &[0u8; 64]);
    assert!(reg
        .try_enroll(&Address::generate(&e), &String::from_str(&e, "x"), &zero)
        .is_err());
}

#[test]
fn names_are_bounded_and_unknown_numbers_fail() {
    let (e, reg) = setup();
    let who = Address::generate(&e);
    assert_eq!(
        reg.try_enroll(&who, &String::from_str(&e, ""), &point(&e)),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            Error::BadName as u32
        )))
    );
    let long = String::from_str(&e, "0123456789012345678901234567890123456789012345678");
    assert_eq!(
        reg.try_enroll(&who, &long, &point(&e)),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            Error::BadName as u32
        )))
    );
    assert_eq!(
        reg.try_viewer(&5),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            Error::NotFound as u32
        )))
    );
}
