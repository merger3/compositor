export const ErrorCode = {
	InvalidContextCode: 1,
	UnsupportedActionCode: 2,
	MissingRequiredHeaderCode: 3,
	InvalidRequestBodyCode: 5,
	AuthorizationFailed: 7,
	MissingRequiredParameterCode: 8,
	BackendUnavailable: 9,
	BackendCallFailed: 10,
} as const;
