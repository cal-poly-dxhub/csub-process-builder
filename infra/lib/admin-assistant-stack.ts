// The whole deployment, as drawn on page 7 of docs/platform.drawio. One address: CloudFront
// serves the page from S3 and sends /api/* to one streaming Lambda (today's server behind the
// Lambda Web Adapter), which reads DynamoDB, S3 and Bedrock and checks a Cognito sign-in on
// every call. Streaming and the edge are the SJSU navigator's setup; the sign-in is Minute
// Maker's and the CSUB chat assistant's. Pay per use throughout.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_ssm as ssm,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { Config } from "./config.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, "../../app");
const SITE = path.join(APP, "dist"); // vite build
const LAMBDA = path.join(APP, "lambda-dist"); // npm run build:lambda

// AWS publishes the adapter per region; the same version the SJSU navigator runs.
const LWA_LAYER_ACCOUNT = "753240598075";
const LWA_LAYER_VERSION = 28;
const API_PORT = 8080;

export interface AdminAssistantProps extends StackProps {
  config: Config; // config.yaml
}

export class AdminAssistantStack extends Stack {
  constructor(scope: Construct, id: string, props: AdminAssistantProps) {
    super(scope, id, props);
    const { config } = props;

    for (const [what, file] of [
      ["the page", path.join(SITE, "index.html")],
      ["the Lambda bundle", path.join(LAMBDA, "index.mjs")],
    ]) {
      if (!fs.existsSync(file)) throw new Error(`No build of ${what} at ${file}. In app/: npm run build && npm run build:lambda (cdk synth and cdk deploy do this).`);
    }

    // The catalog: one table grouped by process (app/server/catalog.ts), with the "processes"
    // index over the process rows. Named, so copy-catalog and local tools can point at it.
    const table = new dynamodb.TableV2(this, "Catalog", {
      tableName: config.catalog.tableName,
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "row", type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [
        {
          indexName: "processes",
          partitionKey: { name: "kind", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "title", type: dynamodb.AttributeType.STRING },
        },
      ],
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN, // the processes outlive the stack
    });

    // The documents, filed by process under docs/, and the Autofill cache under demo-samples/.
    // The browser moves document bytes itself through signed links, so the bucket allows the
    // browser's PUT and GET; the signed link is what lets anyone in, not the CORS rule.
    const docs = new s3.Bucket(this, "Documents", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT],
          allowedOrigins: ["*"],
          allowedHeaders: ["*"],
          maxAge: 3600,
        },
      ],
    });

    // The page, private; CloudFront is the only way in.
    const site = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY, // rebuilt from the repo on every deploy
      autoDeleteObjects: true,
    });

    // The server: a Node HTTP server (app/server/lambda.ts) that the Lambda Web Adapter starts
    // through run.sh and forwards each request to, streaming the response back.
    const logGroup = new logs.LogGroup(this, "ApiLogs", { retention: config.api.logRetention, removalPolicy: RemovalPolicy.DESTROY });
    const authParameter = `/${this.stackName}/auth`;
    const api = new lambda.Function(this, "Api", {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.X86_64,
      handler: "run.sh",
      code: lambda.Code.fromAsset(LAMBDA),
      layers: [lambda.LayerVersion.fromLayerVersionArn(this, "LambdaWebAdapter", `arn:${this.partition}:lambda:${this.region}:${LWA_LAYER_ACCOUNT}:layer:LambdaAdapterLayerX86:${LWA_LAYER_VERSION}`)],
      // An AI run is a few minutes; 15 is Lambda's most.
      timeout: Duration.minutes(config.api.timeoutMinutes),
      memorySize: config.api.memoryMb,
      logGroup,
      environment: {
        AWS_LAMBDA_EXEC_WRAPPER: "/opt/bootstrap",
        AWS_LWA_INVOKE_MODE: "response_stream", // the adapter's half of streaming; the Function URL's is below
        PORT: String(API_PORT),
        ADMIN_ASSISTANT_TABLE: table.tableName,
        ADMIN_ASSISTANT_BUCKET: docs.bucketName,
        // By name, not value: the pool's invite email names the site, the site sends /api here,
        // so this function naming the pool would be a cycle. lambda.ts reads it at start.
        ADMIN_ASSISTANT_AUTH_PARAMETER: authParameter,
        ADMIN_ASSISTANT_SEED: "0", // the examples aren't seeded; copy-catalog brings the real catalog
        ADMIN_ASSISTANT_MODEL: config.ai.model,
        ADMIN_ASSISTANT_THINKING: config.ai.thinking ? "on" : "off",
        ADMIN_ASSISTANT_RUN_STEPS: config.ai.runSteps ? "on" : "off",
      },
    });
    table.grantReadWriteData(api);
    docs.grantReadWrite(api);
    api.addToRolePolicy(new iam.PolicyStatement({ actions: ["ssm:GetParameter"], resources: [`arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${authParameter}`] }));
    // The pool by wildcard, for the same reason: a reference here is the cycle again.
    api.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cognito-idp:ListUsers", "cognito-idp:ListUsersInGroup", "cognito-idp:AdminCreateUser", "cognito-idp:AdminAddUserToGroup", "cognito-idp:AdminRemoveUserFromGroup"],
        resources: [`arn:${this.partition}:cognito-idp:${this.region}:${this.account}:userpool/*`],
      }),
    );
    // Claude on Bedrock through the US cross-region profile: the profile here, and the models it
    // routes to in every US region.
    api.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [`arn:${this.partition}:bedrock:${this.region}:${this.account}:inference-profile/us.anthropic.claude-*`, `arn:${this.partition}:bedrock:*::foundation-model/anthropic.claude-*`],
      }),
    );

    // IAM, never NONE: only CloudFront's signed requests get in. Streaming, to match the adapter.
    const apiUrl = api.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM, invokeMode: lambda.InvokeMode.RESPONSE_STREAM });

    // One address. The page from S3; /api/* to the function, signed at the edge, never cached,
    // never compressed (compressing holds bytes back), waiting up to 60s between bytes (the most
    // without a quota request; the server sends a keepalive every 15s).
    const edgeOac = new cloudfront.FunctionUrlOriginAccessControl(this, "ApiAccess", { signing: cloudfront.Signing.SIGV4_ALWAYS });
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "CSUB Admin Assistant",
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
      additionalBehaviors: {
        "/api/*": {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(apiUrl, {
            originAccessControl: edgeOac,
            readTimeout: Duration.seconds(60),
            keepaliveTimeout: Duration.seconds(60),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // Not the Host header: the signature is over the origin's own. The rest goes through,
          // the token and the body hash included.
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          compress: false,
        },
      },
    });
    // Invoking a Function URL needs both lambda:InvokeFunctionUrl and lambda:InvokeFunction (since
    // October 2025). This CDK grants both to the distribution; older ones granted only the first.
    const siteUrl = `https://${distribution.distributionDomainName}`;

    // Sign-in: the pool's own directory, invite only. The invitation email (the CSUB chat
    // assistant's) carries a temporary password; the page makes the person choose their own on
    // first sign-in. One group, builders; everyone else gets the Processes screen.
    const userPool = new cognito.UserPool(this, "UserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: true, tempPasswordValidity: Duration.days(7) },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      userInvitation: {
        emailSubject: "Your sign-in for the CSUB Admin Assistant",
        emailBody:
          `You have been given a sign-in for the CSUB Admin Assistant at ${siteUrl}<br><br>` +
          "Email: {username}<br>Temporary password: {####}<br><br>" +
          "You will be asked to choose your own password when you first sign in. The temporary password expires in 7 days.",
      },
      userVerification: {
        emailSubject: "Your CSUB Admin Assistant code",
        emailBody: "Your code is {####}. It expires in an hour.",
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      // An email change waits until the new address is verified; until then the account keeps the
      // old one. The email names the person in the app (who saved, who published), so it can't
      // be switched to someone else's on the strength of an unverified change.
      keepOriginal: { email: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN, // sign-ins outlive the stack
    });
    userPool.addGroup("Builders", { groupName: "builders", description: "Build and publish processes, invite people" });
    const client = userPool.addClient("Site", {
      generateSecret: false,
      authFlows: { userSrp: true }, // what amazon-cognito-identity-js speaks
      preventUserExistenceErrors: true,
      disableOAuth: true,
      // What a signed-in person may change on their own account: their locale, and nothing else,
      // their email above all (the server's AdminCreateUser sets it). Left unset, Cognito lets them
      // write every standard attribute; an empty list isn't clearly "none", so one harmless
      // attribute makes it definite. First sign-in's new password sends no attributes.
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ locale: true }),
    });

    // The ids the Lambda trusts, by name (see ADMIN_ASSISTANT_AUTH_PARAMETER above).
    new ssm.StringParameter(this, "AuthParameter", {
      parameterName: authParameter,
      stringValue: JSON.stringify({ userPoolId: userPool.userPoolId, clientId: client.userPoolClientId }),
      description: "The Cognito user pool and app client the admin-assistant API verifies sign-in tokens against",
    });

    // The built page, and config.json with the sign-in ids (which exist only once deployed).
    // No caching: CloudFront drops its copy on each deploy, and the browser checks back.
    new s3deploy.BucketDeployment(this, "SiteContent", {
      destinationBucket: site,
      sources: [s3deploy.Source.asset(SITE), s3deploy.Source.jsonData("config.json", { region: this.region, userPoolId: userPool.userPoolId, clientId: client.userPoolClientId })],
      distribution,
      distributionPaths: ["/*"],
      cacheControl: [s3deploy.CacheControl.noCache()],
      logGroup: new logs.LogGroup(this, "SiteContentLogs", { retention: config.api.logRetention, removalPolicy: RemovalPolicy.DESTROY }),
    });

    new CfnOutput(this, "SiteUrl", { value: siteUrl });
    new CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new CfnOutput(this, "ClientId", { value: client.userPoolClientId });
    new CfnOutput(this, "TableName", { value: table.tableName });
    new CfnOutput(this, "DocumentsBucket", { value: docs.bucketName });
    new CfnOutput(this, "ApiFunctionUrl", { value: apiUrl.url, description: "IAM-signed; the control for checking the edge streams (curl with SigV4 and compare)" });
    new CfnOutput(this, "FirstBuilder", { value: "In app/: npm run invite -- you@csub.edu --builder", description: "Gives the first person a sign-in; after that, builders invite from the People screen" });
  }
}
