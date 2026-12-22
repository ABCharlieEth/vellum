use super::*;
use soroban_sdk::{testutils::Address as _, xdr::ToXdr, BytesN, String};
use stellar_confidential::{
    verifier::{CircuitType, ConfidentialVerifier},
    RegisterData, RegisterPayload,
};
use vellum_registry::{Registry, RegistryClient};

/// Accepts every proof, so these tests are about the binding and not the circuits.
#[contract]
struct AnyProof;

#[contractimpl(contracttrait)]
impl ConfidentialVerifier for AnyProof {
    fn register_verification_key(_e: &Env, _c: CircuitType, _key: Bytes, _by: Address) {}
    fn update_verification_key(_e: &Env, _c: CircuitType, _key: Bytes, _by: Address) {}
    fn verify_proof(_e: &Env, _c: CircuitType, _inputs: Bytes, _proof: Bytes) -> bool {
        true
    }
}

/// The Grumpkin generator (1, sqrt(-16)).
fn point(e: &Env) -> BytesN<64> {
    let mut bytes = [0u8; 64];
    bytes[31] = 1;
    bytes[39..].copy_from_slice(&[
        0x02, 0xcf, 0x13, 0x5e, 0x75, 0x06, 0xa4, 0x5d, 0x63, 0x2d, 0x27, 0x0d, 0x45, 0xf1, 0x18,
        0x12, 0x94, 0x83, 0x3f, 0xc4, 0x8d, 0x82, 0x3f, 0x27, 0x2c,
    ]);
    BytesN::from_array(e, &bytes)
}

fn setup<'a>() -> (Env, RegistryClient<'a>, VellumTokenClient<'a>, Bytes) {
    let e = Env::default();
    e.mock_all_auths();
    let registry = e.register(Registry, ());
    let verifier = e.register(AnyProof, ());
    let asset = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let token = e.register(VellumToken, (asset, verifier, registry.clone()));
    let data = RegisterData {
        payload: RegisterPayload {
            y: point(&e),
            pvk: point(&e),
        },
        proof: Bytes::new(&e),
    }
    .to_xdr(&e);
    (
        e.clone(),
        RegistryClient::new(&e, &registry),
        VellumTokenClient::new(&e, &token),
        data,
    )
}

#[test]
fn an_account_opens_only_under_a_viewer_that_is_enrolled() {
    let (e, registry, token, data) = setup();
    let holder = Address::generate(&e);
    assert!(token.try_register(&holder, &0, &data).is_err());
    let id = registry.enroll(
        &Address::generate(&e),
        &String::from_str(&e, "Accountant"),
        &point(&e),
    );
    token.register(&holder, &id, &data);
    assert_eq!(token.confidential_balance(&holder).auditor_id, id);
}

#[test]
fn the_choice_of_viewer_cannot_be_changed() {
    let (e, registry, token, data) = setup();
    let holder = Address::generate(&e);
    for name in ["First", "Second"] {
        registry.enroll(
            &Address::generate(&e),
            &String::from_str(&e, name),
            &point(&e),
        );
    }
    token.register(&holder, &0, &data);
    assert!(token.try_register(&holder, &1, &data).is_err());
    assert_eq!(token.confidential_balance(&holder).auditor_id, 0);
}
