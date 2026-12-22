use soroban_sdk::{contracterror, contracttype, Address, Bytes, BytesN, String, Vec};

/// X-Wing public key: ML-KEM-768 (1184 bytes) followed by X25519 (32 bytes).
pub type EncryptionKey = BytesN<1216>;

/// Ten years, in seconds.
pub const MAX_PERIOD: u64 = 315_360_000;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub vendor: Address,
    pub customer: Address,
    /// May order a release, for example an escrow agent or a law firm.
    pub arbiter: Address,
    pub custodians: Vec<Address>,
    /// How many shares open the archive.
    pub threshold: u32,
    pub token: Address,
    /// Paid to the vendor for a confirmed deposit, at most once per `fee_every`.
    pub vendor_fee: i128,
    /// Paid to each custodian that counts towards a threshold, for the deposits
    /// that pay the vendor and for a release.
    pub custodian_fee: i128,
    /// The periods are in seconds.
    pub fee_every: u64,
    pub check_in_every: u64,
    /// How long the vendor has to answer a release request.
    pub answer_period: u64,
}

impl Terms {
    /// What a release costs in custodian fees.
    pub(crate) fn release_cost(&self) -> Result<i128, Error> {
        self.custodian_fee
            .checked_mul(self.threshold as i128)
            .ok_or(Error::InvalidAmount)
    }

    pub(crate) fn deposit_cost(&self) -> Result<i128, Error> {
        self.release_cost()?
            .checked_add(self.vendor_fee)
            .ok_or(Error::InvalidAmount)
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Agreement {
    pub terms: Terms,
    /// Money for later deposits.
    pub funds: i128,
    /// Money set aside for the latest deposit until it is confirmed.
    pub reserved: i128,
    /// Money for the custodians' fees in a release.
    pub release_reserve: i128,
    /// Unix time in seconds, here and below. 0 means never.
    pub last_paid_at: u64,
    pub last_check_in: u64,
    /// Number of deposits, which is also the number of the latest one.
    pub deposits: u32,
    /// The last deposit that enough custodians confirmed. 0 means none.
    pub protected: u32,
    pub requested_at: u64,
    pub ordered: bool,
    pub closed: bool,
    /// Custodians that passed on their share, in order.
    pub handed_over: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Release {
    pub version: String,
    /// SHA-256 of the encrypted archive.
    pub archive_hash: BytesN<32>,
    /// Where the encrypted archive is kept. May be empty.
    pub archive_uri: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SealedShare {
    /// SHA-256 of the custodian key that the share is sealed to.
    pub key_id: BytesN<32>,
    /// SHA-256 of the share, so that the customer can check what it receives.
    pub commitment: BytesN<32>,
    pub sealed: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    pub release: Release,
    pub shares: Vec<SealedShare>,
    pub confirmed: Vec<Address>,
    pub deposited_at: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Stage {
    AwaitingDeposit = 0,
    Protected = 1,
    ReleaseRequested = 2,
    Released = 3,
    Closed = 4,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// There is no agreement with this number.
    NoAgreement = 1,
    /// The agreement is closed.
    AgreementClosed = 2,
    /// The release to the customer is already open.
    AlreadyReleased = 3,
    /// The amount is negative, zero or too large.
    InvalidAmount = 4,
    /// Vendor, customer and arbiter must be three different addresses.
    InvalidParties = 5,
    /// There must be 2 to 7 different custodians, none of them the vendor or the customer, and a threshold of at least 2.
    InvalidCustodians = 6,
    /// Periods must be longer than zero and at most ten years.
    InvalidPeriod = 7,
    /// The version or the archive address is missing or too long.
    InvalidRelease = 8,
    /// There must be one sealed share of at most 2,048 bytes for each custodian.
    InvalidShares = 9,
    /// The reader has not published an encryption key.
    NoEncryptionKey = 10,
    /// The share was sealed to a key that its reader has since replaced.
    KeyReplaced = 11,
    /// This is not the deposit that the agreement is at.
    WrongDeposit = 12,
    /// This address is not a custodian of the agreement.
    NotACustodian = 13,
    /// This was already done.
    AlreadyDone = 14,
    /// No deposit has been confirmed by enough custodians.
    NothingProtected = 15,
    /// The vendor's next check-in is not overdue.
    VendorNotOverdue = 16,
    /// The release is not open.
    ReleaseNotOpen = 17,
}
