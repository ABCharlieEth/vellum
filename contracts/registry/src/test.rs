use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Env,
};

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

#[test]
fn a_second_spelling_of_a_valid_point_is_refused() {
    let (e, reg) = setup();
    // x = 1 + p, the same point written with a coordinate past the field size.
    let mut bytes = point(&e).to_array();
    bytes[..32].copy_from_slice(&[
        0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58,
        0x5d, 0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00,
        0x00, 0x02,
    ]);
    assert!(reg
        .try_enroll(
            &Address::generate(&e),
            &String::from_str(&e, "x"),
            &BytesN::from_array(&e, &bytes)
        )
        .is_err());
}

#[test]
fn nobody_can_enroll_in_the_name_of_another_account() {
    let e = Env::default(); // no mocked signatures here
    let reg = RegistryClient::new(&e, &e.register(Registry, ()));
    assert!(reg
        .try_enroll(
            &Address::generate(&e),
            &String::from_str(&e, "x"),
            &point(&e)
        )
        .is_err());
    assert_eq!(reg.count(), 0);
}

#[test]
fn a_key_is_still_readable_after_a_quiet_hundred_days() {
    let (e, reg) = setup();
    reg.enroll(
        &Address::generate(&e),
        &String::from_str(&e, "Accountant"),
        &point(&e),
    );
    e.ledger().with_mut(|l| l.sequence_number += 100 * DAY);
    assert_eq!(reg.get_key(&0), point(&e));
    assert_eq!(reg.count(), 1);
}
